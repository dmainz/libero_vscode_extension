import { promises as fs } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { LanguageClient, TransportKind, type LanguageClientOptions } from "vscode-languageclient/node";
import {
  componentHdlCandidates,
  hdlLanguageOf,
  SLANG_CONFIG,
  slangConfigEdit,
  VHDL_LS_CONFIG,
  vhdlLsConfigEdit,
  type ConfigEdit,
  type LiberoProject,
  findMacroLibrary,
  HDL_CHANGED_NOTIFICATION,
  HDL_CONTEXT_NOTIFICATION,
  parseHdl,
  stubFile,
  type HdlContext,
  type MacroLibrary,
} from "@libero/core";
import type { ProjectService } from "./projectService";

/** HDL documents, by language id (when an HDL extension is installed) and by file extension. */
export const HDL_SELECTOR = [
  { scheme: "file", language: "verilog" },
  { scheme: "file", language: "systemverilog" },
  { scheme: "file", language: "vhdl" },
  { scheme: "file", pattern: "**/*.{v,vh,sv,svh,vhd,vhdl}" },
];

/** Tcl documents: the language id this extension contributes, and the file extension. */
export const TCL_SELECTOR = [
  { scheme: "file", language: "tcl" },
  { scheme: "file", pattern: "**/*.tcl" },
  // A new, unsaved script set to Tcl.
  { scheme: "untitled", language: "tcl" },
  // PDC and SDC constraint files (Tcl syntax; M6).
  { scheme: "file", language: "pdc" },
  { scheme: "file", language: "sdc" },
  { scheme: "file", pattern: "**/*.{pdc,sdc}" },
  { scheme: "untitled", language: "pdc" },
  { scheme: "untitled", language: "sdc" },
];

const SLANG_EXTENSION = "hudson-river-trading.vscode-slang";
/** How long after start-up to check that slang-server is running. */
const SLANG_CHECK_DELAY_MS = 20_000;

/** The parts of slang's (undocumented) extension exports read here; checked defensively. */
interface SlangApi {
  client?: { isRunning?: () => boolean; onDidChangeState?: (f: () => void) => vscode.Disposable };
}

/** True only when slang's extension is active and its language client is running. */
function slangServerRunning(): boolean {
  const ext = vscode.extensions.getExtension<SlangApi>(SLANG_EXTENSION);
  try {
    return ext?.isActive === true && ext.exports?.client?.isRunning?.() === true;
  } catch {
    return false;
  }
}

/** The walkthrough contributed in package.json, shown on install and by Libero: Get Started. */
export const SETUP_WALKTHROUGH = "libero-vscode.libero#libero.setup";

/** Opens the Get Started walkthrough, optionally at one of its steps. */
export function showSetup(step?: string): Thenable<unknown> {
  return vscode.commands.executeCommand(
    "workbench.action.openWalkthrough",
    step ? { category: SETUP_WALKTHROUGH, step: `${SETUP_WALKTHROUGH}#${step}` } : SETUP_WALKTHROUGH,
    false,
  );
}

/** Bump when the stub file layout changes, so older stubs are regenerated. */
const STUB_FORMAT = 2;

/** Generated stub files (ports and parameters only) for the family's macros. */
export interface MacroStubs {
  verilog?: string;
  vhdl?: string;
}

/**
 * Runs the Libero language server and keeps it told about the active project: the device
 * family's macro library in the Libero install, and the project's generated components.
 * Component HDL is re-read when it changes on disk (a regenerated core).
 */
export class HdlClient implements vscode.Disposable {
  private client?: LanguageClient;
  private ready?: Promise<void>;
  private watcher?: vscode.FileSystemWatcher;
  private watchedDir?: string;
  private readonly sub: vscode.Disposable;
  private _context?: HdlContext;
  private _stubs: MacroStubs = {};
  private updating: Promise<void> = Promise.resolve();
  private readonly slangSubs: vscode.Disposable[] = [];

  constructor(
    private readonly extension: vscode.ExtensionContext,
    private readonly service: ProjectService,
    private readonly log: vscode.LogOutputChannel,
    /** Write the HDL servers' config files into the workspace. Off in extension tests (read-only fixture). */
    private readonly writeConfigs: boolean,
  ) {
    this.sub = service.onDidChange(() => void this.update());
  }

  get context(): HdlContext | undefined {
    return this._context;
  }

  get stubs(): MacroStubs {
    return this._stubs;
  }

  start(): Promise<void> {
    if (!this.ready) {
      const serverModule = this.extension.asAbsolutePath(path.join("dist", "server.js"));
      const options: LanguageClientOptions = {
        documentSelector: [...HDL_SELECTOR, ...TCL_SELECTOR],
        outputChannel: this.log,
      };
      this.client = new LanguageClient(
        "libero",
        "Libero language server",
        {
          run: { module: serverModule, transport: TransportKind.ipc },
          debug: { module: serverModule, transport: TransportKind.ipc },
        },
        options,
      );
      this.ready = this.client.start().then(() => {
        this.log.info("Libero language server started.");
        this.followSlang();
        return this.update();
      });
    }
    return this.ready;
  }

  /** Sends a notification once the language server is running (dropped if it never starts). */
  async notify(method: string, params: unknown): Promise<void> {
    try {
      await this.start();
      await this.client?.sendNotification(method, params);
    } catch (e) {
      this.log.warn(
        `Not sent to the language server (${method}): ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * slang-server may start after us (its extension first asks to download the server), and may
   * stop or restart; re-send the context when it does, so macros are offered exactly once.
   */
  private followSlang(): void {
    this.scheduleSlangCheck();
    const ext = vscode.extensions.getExtension<SlangApi>(SLANG_EXTENSION);
    if (!ext) {
      return;
    }
    let watched: unknown;
    const hook = (api: SlangApi | undefined) => {
      const client = api?.client;
      if (client && client !== watched && typeof client.onDidChangeState === "function") {
        watched = client;
        this.slangSubs.push(client.onDidChangeState(() => void this.update()));
      }
    };
    // Waits for slang's activation without delaying ours. A restart replaces its client, so look
    // again whenever the project changes.
    void Promise.resolve(ext.activate())
      .then((api) => {
        hook(api);
        return this.update();
      })
      .catch(() => undefined);
    this.slangSubs.push(this.service.onDidChange(() => hook(ext.isActive ? ext.exports : undefined)));
  }

  /**
   * Once per session, a while after start-up (slang's own install prompt comes first): if the
   * project has Verilog and slang-server is still not running, say what is missing and offer the
   * install. Completion does not need slang; checking, hover and go-to-definition do.
   */
  private scheduleSlangCheck(): void {
    const timer = setTimeout(() => void this.checkSlang(), SLANG_CHECK_DELAY_MS);
    this.slangSubs.push({ dispose: () => clearTimeout(timer) });
  }

  private async checkSlang(): Promise<void> {
    const project = this.service.state.project;
    if (!project || !this.languages(project).has("verilog") || slangServerRunning()) {
      return;
    }
    const installed = vscode.extensions.getExtension(SLANG_EXTENSION) !== undefined;
    const action = installed ? "Install slang-server" : "Install slang extension";
    const choice = await vscode.window.showWarningMessage(
      "Libero: slang-server is not running, so Verilog errors, hover and go-to-definition for " +
        "Microchip macros and your components are unavailable. Instantiation completion still works.",
      action,
      "What is this?",
    );
    if (choice === "Install slang-server") {
      this.installSlangServer();
    } else if (choice === "Install slang extension") {
      void vscode.commands.executeCommand("workbench.extensions.installExtension", SLANG_EXTENSION);
    } else if (choice === "What is this?") {
      void showSetup("installed");
    }
  }

  /**
   * Asks slang's extension to start its server. With no server installed, that shows slang's own
   * download prompt. Never awaited: slang's restart waits until the prompt is answered.
   */
  installSlangServer(): void {
    if (!vscode.extensions.getExtension(SLANG_EXTENSION)) {
      void vscode.commands.executeCommand("workbench.extensions.installExtension", SLANG_EXTENSION);
      return;
    }
    if (slangServerRunning()) {
      void vscode.window.showInformationMessage("Libero: slang-server is already running.");
      return;
    }
    void Promise.resolve(vscode.commands.executeCommand("slang.restartLanguageServer")).then(
      undefined,
      () => undefined,
    );
  }

  /** Recomputes the context from the project and sends it to the server (one update at a time). */
  update(): Promise<void> {
    this.updating = this.updating.then(
      () => this.doUpdate(),
      () => this.doUpdate(),
    );
    return this.updating;
  }

  private async doUpdate(): Promise<void> {
    const { project, install } = this.service.state;
    const family = project?.device.family ?? "";
    let lib: MacroLibrary | undefined;
    if (install && family) {
      lib = await findMacroLibrary(install.root, family);
      if (!lib) {
        this.log.warn(`No macro library found for family ${family} in ${install.root}.`);
      }
    }
    this.watch(project?.projectDir);
    try {
      this._stubs = lib && install ? await this.writeStubs(lib, install.version || install.release) : {};
    } catch (e) {
      this._stubs = {};
      this.log.warn(`Macro stubs not written: ${e instanceof Error ? e.message : String(e)}`);
    }
    let slangHasStubs = false;
    if (project && lib && this.writeConfigs && this.enabled()) {
      slangHasStubs = (await this.writeServerConfigs(project, lib.library)).slang;
    }
    // slang-server completes the macros itself once it indexes the stubs; offering them too would
    // list each macro twice.
    const slangActive = slangServerRunning();
    void vscode.commands.executeCommand("setContext", "libero.slangServerRunning", slangActive);
    const context: HdlContext = {
      family,
      macroLibrary: lib?.library,
      macroFiles: { verilog: lib?.verilogFile, vhdl: lib?.vhdlFile },
      components: (project?.components ?? []).map((c) => ({
        name: c.name,
        files: componentHdlCandidates(c),
      })),
      macrosCompletedElsewhere: slangActive && slangHasStubs ? ["verilog"] : [],
    };
    this._context = context;
    if (this.client?.isRunning()) {
      await this.client.sendNotification(HDL_CONTEXT_NOTIFICATION, context);
      this.log.info(
        `HDL completion: ${family || "no family"} macros from ${lib?.verilogFile ?? lib?.vhdlFile ?? "(none)"}` +
          `${slangActive && slangHasStubs ? " (Verilog macros completed by slang-server)" : ""}; ` +
          `components: ${context.components.map((c) => c.name).join(", ") || "(none)"}.`,
      );
    }
  }

  private enabled(): boolean {
    return vscode.workspace.getConfiguration("libero").get<boolean>("hdl.writeServerConfigs", true);
  }

  /** The project's HDL languages, from its preferred language and its source files. */
  private languages(project: LiberoProject): Set<"verilog" | "vhdl"> {
    const out = new Set<"verilog" | "vhdl">();
    const pref = project.hdl.language.toUpperCase();
    if (pref.includes("VERILOG")) {
      out.add("verilog");
    }
    if (pref.includes("VHDL")) {
      out.add("vhdl");
    }
    for (const f of project.files) {
      const l = hdlLanguageOf(f.path);
      if (l) {
        out.add(l);
      }
    }
    return out;
  }

  /**
   * Points slang-server (.slang/server.json) and VHDL-LS (vhdl_ls.toml) at the macro stubs.
   * Both read their file from the workspace root, so it goes in the workspace folder holding the
   * project. Only the parts the extension owns are changed.
   */
  private async writeServerConfigs(project: LiberoProject, library: string): Promise<{ slang: boolean }> {
    const result = { slang: false };
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.prjxPath));
    if (!folder) {
      return result;
    }
    const root = folder.uri.fsPath;
    const langs = this.languages(project);
    const owned = path.join(this.extension.globalStorageUri.fsPath, "hdl-stubs");
    const jobs: {
      file: string;
      edit: (text: string | undefined) => ConfigEdit;
      restart?: string;
      slang: boolean;
    }[] = [];
    if (langs.has("verilog") && this._stubs.verilog) {
      const dir = path.dirname(this._stubs.verilog);
      jobs.push({
        file: path.join(root, SLANG_CONFIG),
        edit: (t) => slangConfigEdit(t, dir, owned),
        restart: "slang.restartLanguageServer",
        slang: true,
      });
    }
    if (langs.has("vhdl") && this._stubs.vhdl) {
      const vhd = this._stubs.vhdl;
      jobs.push({
        file: path.join(root, VHDL_LS_CONFIG),
        edit: (t) => vhdlLsConfigEdit(t, library, vhd),
        restart: undefined,
        slang: false,
      });
    }
    for (const job of jobs) {
      let existing: string | undefined;
      try {
        existing = await fs.readFile(job.file, "utf8");
      } catch {
        existing = undefined;
      }
      const edit = job.edit(existing);
      if (edit.kind === "skip") {
        this.log.warn(`Not updating ${job.file}: ${edit.reason}.`);
        continue;
      }
      if (job.slang) {
        result.slang = true;
      }
      if (edit.kind === "unchanged") {
        continue;
      }
      await fs.mkdir(path.dirname(job.file), { recursive: true });
      await fs.writeFile(job.file, edit.text);
      this.log.info(`Updated ${job.file} to point at the macro stubs.`);
      // A running slang-server reads its config only on restart. Only restart one that is running:
      // restarting a server that is not installed re-asks to download it and supersedes a prompt
      // the user has not answered yet. Never wait on it: slang's restart waits on that prompt.
      // VHDL-LS watches vhdl_ls.toml itself.
      if (job.restart && slangServerRunning()) {
        void Promise.resolve(vscode.commands.executeCommand(job.restart)).then(undefined, () => undefined);
      }
    }
    return result;
  }

  /** Watches the project's component folder; a regenerated core's ports are re-read. */
  private watch(projectDir: string | undefined) {
    if (projectDir === this.watchedDir) {
      return;
    }
    this.watcher?.dispose();
    this.watcher = undefined;
    this.watchedDir = projectDir;
    if (!projectDir) {
      return;
    }
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(projectDir), "component/**/*.{v,vhd}"),
    );
    const changed = (uri: vscode.Uri) =>
      void this.client?.sendNotification(HDL_CHANGED_NOTIFICATION, { file: uri.fsPath });
    this.watcher.onDidChange(changed);
    this.watcher.onDidCreate(changed);
    this.watcher.onDidDelete(changed);
  }

  /** Writes ports-and-parameters stubs of the family's macros once per Libero version and family. */
  private async writeStubs(lib: MacroLibrary, version: string): Promise<MacroStubs> {
    const dir = path.join(
      this.extension.globalStorageUri.fsPath,
      "hdl-stubs",
      `v${STUB_FORMAT}`,
      version,
      lib.family,
    );
    const out: MacroStubs = {};
    const sources = [
      ["verilog", lib.verilogFile, ".v"],
      ["vhdl", lib.vhdlFile, ".vhd"],
    ] as const;
    for (const [language, source, ext] of sources) {
      if (!source) {
        continue;
      }
      const file = path.join(dir, `${lib.library.toLowerCase()}${ext}`);
      try {
        await fs.access(file);
      } catch {
        const mods = parseHdl(await fs.readFile(source, "utf8"), source);
        const header = `${lib.family} macros (ports and parameters only), generated from ${source}`;
        await fs.mkdir(dir, { recursive: true });
        const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
        await fs.writeFile(tmp, stubFile(mods, language, header));
        await fs.rename(tmp, file);
      }
      out[language] = file;
    }
    return out;
  }

  async dispose(): Promise<void> {
    this.sub.dispose();
    this.slangSubs.forEach((d) => d.dispose());
    this.watcher?.dispose();
    await this.client?.stop();
  }
}
