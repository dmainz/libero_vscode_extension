import {
  checkProjectName,
  choicesFor,
  externalDie,
  findSourceFiles,
  generateProjectScript,
  generateScriptJob,
  matchingParts,
  parseHdl,
  partSummary,
  pdcKind,
  readCatalog,
  resolveFolderSetting,
  scanSessions,
  scriptProject,
  setDeviceJob,
  voltagesFor,
  type AddableKind,
  type DeviceCatalog,
  type FileOrigin,
  type HdlModule,
  type NewProjectDevice,
  type NewProjectFile,
  type PartQuery,
} from "@libero/core";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { JobRunner } from "./jobRunner";
import type { ProjectService } from "./projectService";

/** Source and constraint files offered for a new project. */
/** Libero outputs, packages and VCS folders; folders holding a .prjx are skipped separately. */
const EXCLUDE_GLOB =
  "{**/node_modules/**,**/.git/**,**/designer/**,**/synthesis/**,**/simulation/**,**/component/**,**/smartgen/**}";

const BACK = Symbol("back");
type Step<T> = T | typeof BACK | undefined;

interface PickItem<T> extends vscode.QuickPickItem {
  value: T;
}

/** One step of a multi-step QuickPick, with a Back button after the first step. */
async function pickStep<T>(
  title: string,
  step: number,
  total: number,
  items: PickItem<T>[],
  active?: T,
  placeholder?: string,
): Promise<Step<T>> {
  const qp = vscode.window.createQuickPick<PickItem<T>>();
  qp.title = title;
  qp.step = step;
  qp.totalSteps = total;
  qp.placeholder = placeholder;
  qp.items = items;
  qp.matchOnDescription = true;
  qp.buttons = step > 1 ? [vscode.QuickInputButtons.Back] : [];
  const current = items.find((i) => i.value === active);
  if (current) {
    qp.activeItems = [current];
  }
  try {
    return await new Promise<Step<T>>((resolve) => {
      qp.onDidTriggerButton(() => resolve(BACK));
      qp.onDidAccept(() => resolve(qp.selectedItems[0]?.value));
      qp.onDidHide(() => resolve(undefined));
      qp.show();
    });
  } finally {
    qp.dispose();
  }
}

type DeviceField = "family" | "die" | "package" | "speed" | "range" | "voltage";
const DEVICE_STEPS: DeviceField[] = ["family", "die", "package", "speed", "range", "voltage"];
const STEP_LABELS: Record<DeviceField, string> = {
  family: "Family",
  die: "Die",
  package: "Package",
  speed: "Speed grade",
  range: "Temperature range",
  voltage: "Core voltage",
};

/**
 * Cascading device picker, in the order of Libero's New Project wizard. A step with one choice
 * is taken automatically (and skipped again when going back). With `fixedFamily` the family
 * step is skipped (set_device cannot change it).
 */
export async function pickDevice(
  catalog: DeviceCatalog,
  title: string,
  initial: Partial<NewProjectDevice> = {},
  fixedFamily?: string,
): Promise<NewProjectDevice | undefined> {
  const chosen: Record<DeviceField, string> = {
    family: fixedFamily ?? initial.family ?? "",
    die: initial.die ?? "",
    package: initial.package ?? "",
    speed: initial.speed ?? "",
    range: initial.partRange ?? "",
    voltage: initial.coreVoltage ?? "",
  };
  const auto = new Set<number>();
  let i = fixedFamily ? 1 : 0;
  const first = i;
  while (i < DEVICE_STEPS.length) {
    const field = DEVICE_STEPS[i]!;
    const q = queryUpTo(chosen, i);
    const values =
      field === "voltage" ? voltagesFor(catalog, chosen.die, chosen.range) : choicesFor(catalog, field, q);
    if (values.length <= 1) {
      chosen[field] = values[0] ?? "";
      auto.add(i);
      i++;
      continue;
    }
    auto.delete(i);
    const items = values.map((v) => ({ label: v, value: v, ...describe(catalog, field, q, v) }));
    const active = values.find((v) => v.toLowerCase() === chosen[field].toLowerCase());
    const r = await pickStep(
      title,
      i + 1 - first,
      DEVICE_STEPS.length - first,
      items,
      active,
      STEP_LABELS[field],
    );
    if (r === undefined) {
      return undefined;
    }
    if (r === BACK) {
      do {
        i--;
      } while (i > first && auto.has(i));
      if (i < first) {
        i = first;
      }
      continue;
    }
    // Later choices stay as the highlighted default where they still exist.
    chosen[field] = r;
    i++;
  }
  return {
    family: chosen.family,
    die: chosen.die,
    package: chosen.package,
    speed: chosen.speed,
    partRange: chosen.range,
    coreVoltage: chosen.voltage,
  };
}

function queryUpTo(chosen: Record<DeviceField, string>, step: number): PartQuery {
  const q: PartQuery = {};
  const fields = DEVICE_STEPS.slice(0, step).filter((f) => f !== "voltage") as Array<keyof PartQuery>;
  for (const f of fields) {
    q[f] = chosen[f];
  }
  return q;
}

/** Plain names of the part tables' Range codes (set_device help: COM, IND, MIL). */
const RANGE_NAMES: Record<string, string> = {
  COM: "Commercial",
  EXT: "Extended commercial",
  IND: "Industrial",
  MIL: "Military",
  TGRADE1: "Temperature grade 1",
  TGRADE2: "Temperature grade 2",
};

/** Libero license tiers, lowest first. */
function tierRank(tier: string): number {
  const i = ["base", "vista", "summit"].indexOf(tier.toLowerCase());
  return i < 0 ? 99 : i;
}

function describe(
  catalog: DeviceCatalog,
  field: DeviceField,
  q: PartQuery,
  value: string,
): Pick<vscode.QuickPickItem, "description" | "detail"> {
  if (field === "voltage") {
    return { description: "V" };
  }
  const parts = matchingParts(catalog, { ...q, [field]: value });
  const p = parts[0];
  if (!p) {
    return {};
  }
  if (field === "die" || field === "package") {
    return { description: partSummary(p) };
  }
  if (field === "range") {
    // The part table's License column is the Libero license tier a part needs.
    const tiers = [...new Set(parts.map((x) => x.license).filter(Boolean))].sort(
      (a, b) => tierRank(a) - tierRank(b),
    );
    const name = RANGE_NAMES[value.toUpperCase()];
    const needs =
      tiers.length === 0
        ? undefined
        : tiers.length === 1
          ? `needs a ${tiers[0]} license`
          : `needs a ${tiers.join(" or ")} license, by part`;
    const description = [name, needs].filter(Boolean).join(" · ");
    return description ? { description } : {};
  }
  return {};
}

/** Kind of a source or constraint file for create_links / import_files. */
async function fileKind(file: string): Promise<AddableKind | undefined> {
  const ext = path.extname(file).toLowerCase();
  if ([".v", ".sv", ".vh", ".svh", ".vhd", ".vhdl"].includes(ext)) {
    return /(^|[\\/_])(tb|testbench|stimulus)([\\/_.]|$)/i.test(file) ? "tb_hdl" : "hdl";
  }
  switch (ext) {
    case ".sdc":
      return "sdc";
    case ".ndc":
      return "ndc";
    case ".fdc":
      return "net_fdc";
    case ".pdc":
      return pdcKind(await fs.readFile(file, "utf8").catch(() => ""));
  }
  return undefined;
}

const KIND_LABEL: Record<AddableKind, string> = {
  hdl: "HDL source",
  tb_hdl: "testbench",
  sdc: "timing constraints (SDC)",
  io_pdc: "I/O constraints (PDC)",
  fp_pdc: "floorplan constraints (PDC)",
  ndc: "netlist constraints (NDC)",
  net_fdc: "netlist attributes (FDC)",
};

/** Modules no other chosen file instantiates come first: the likely roots. */
async function rootCandidates(files: NewProjectFile[]): Promise<HdlModule[]> {
  const texts = new Map<string, string>();
  const mods: HdlModule[] = [];
  for (const f of files.filter((x) => x.kind === "hdl")) {
    const text = await fs.readFile(f.path, "utf8").catch(() => "");
    texts.set(f.path, text);
    mods.push(...parseHdl(text, f.path));
  }
  const used = (m: HdlModule) =>
    mods.some(
      (o) => o !== m && new RegExp(`\\b${m.name}\\b`).test(stripDecl(texts.get(o.file) ?? "", o.name)),
    );
  return [...mods.filter((m) => !used(m)), ...mods.filter(used)];
}

/** Text of a file without the module's own name, so a module does not count as instantiating itself. */
function stripDecl(text: string, name: string): string {
  return text.replace(new RegExp(`\\b(module|entity)\\s+${name}\\b`, "g"), "");
}

async function exists(p: string): Promise<boolean> {
  return fs.stat(p).then(
    () => true,
    () => false,
  );
}

/** M9: create a project from VS Code, recreate it from its script, change its device. */
export class NewProjectCommands {
  private catalog?: { root: string; catalog: DeviceCatalog };

  constructor(
    private readonly service: ProjectService,
    private readonly jobs: JobRunner,
  ) {}

  register(): vscode.Disposable[] {
    return [
      vscode.commands.registerCommand("libero.newProject", () => this.newProject()),
      vscode.commands.registerCommand("libero.recreateProject", (uri?: vscode.Uri) => this.recreate(uri)),
      vscode.commands.registerCommand("libero.changeDevice", () => this.changeDevice()),
    ];
  }

  private async loadCatalog(): Promise<DeviceCatalog | undefined> {
    const install = this.service.state.install;
    if (!install) {
      void vscode.window.showErrorMessage("No Libero install found. Set libero.installPath.");
      return undefined;
    }
    if (this.catalog?.root !== install.root) {
      try {
        this.catalog = { root: install.root, catalog: await readCatalog(install.root) };
      } catch (e) {
        void vscode.window.showErrorMessage(
          `Could not read the device list from ${install.root}: ${e instanceof Error ? e.message : String(e)}`,
        );
        return undefined;
      }
    }
    if (this.catalog.catalog.parts.length === 0) {
      void vscode.window.showErrorMessage(`No devices found in ${install.root}.`);
      return undefined;
    }
    return this.catalog.catalog;
  }

  private async newProject(): Promise<void> {
    const catalog = await this.loadCatalog();
    if (!catalog) {
      return;
    }
    const title = "New Libero Project";
    const name = await vscode.window.showInputBox({
      title,
      prompt: "Project name",
      placeHolder: "e.g. blinky",
      validateInput: (v) => checkProjectName(v),
    });
    if (!name) {
      return;
    }
    const place = await this.pickHome(name, title);
    if (!place) {
      return;
    }
    const base = place.home;
    if (await exists(path.join(base, "build", name))) {
      void vscode.window.showErrorMessage(
        `${path.join(base, "build", name)} already exists. Choose another name or folder.`,
      );
      return;
    }
    const device = await pickDevice(catalog, `${title}: ${name}`);
    if (!device) {
      return;
    }
    // A new folder has no sources yet: the project starts empty.
    const files = place.fresh ? [] : await this.pickFiles(base, title);
    if (!files) {
      return;
    }
    const hdlFiles = files.filter((f) => f.kind === "hdl" || f.kind === "tb_hdl");
    const vhdl = hdlFiles.filter((f) => /\.vhdl?$/i.test(f.path)).length;
    // The language most of the chosen files use comes first.
    const verilog = { label: "Verilog", value: "VERILOG" as const };
    const vhdlItem = { label: "VHDL", value: "VHDL" as const };
    const lang = await vscode.window.showQuickPick(
      vhdl * 2 > hdlFiles.length ? [vhdlItem, verilog] : [verilog, vhdlItem],
      { title, placeHolder: "Project HDL (language of generated components)" },
    );
    if (!lang) {
      return;
    }
    let root: string | undefined;
    const candidates = await rootCandidates(files);
    if (candidates.length === 1) {
      root = candidates[0]!.name;
    } else if (candidates.length > 1) {
      const r = await vscode.window.showQuickPick(
        [
          ...candidates.map((m) => ({
            label: m.name,
            description: vscode.workspace.asRelativePath(m.file),
            value: m.name as string | undefined,
          })),
          { label: "Set later", description: "no root module yet", value: undefined },
        ],
        { title, placeHolder: "Root (top-level) module" },
      );
      if (!r) {
        return;
      }
      root = r.value;
    }
    let origin: FileOrigin = "linked";
    if (files.length > 0) {
      const o = await vscode.window.showQuickPick(
        [
          {
            label: "Link",
            description: "recommended",
            detail: "Files stay where they are, under version control; the project refers to them.",
            value: "linked" as const,
          },
          {
            label: "Import",
            detail: "Libero copies the files into the project folder; edit the copies there.",
            value: "imported" as const,
          },
        ],
        { title, placeHolder: "Link or import the files?" },
      );
      if (!o) {
        return;
      }
      origin = o.value;
    }

    const scriptPath = path.join(base, `create_${name}.tcl`);
    const location = path.join(base, "build", name);
    if (await exists(scriptPath)) {
      const c = await vscode.window.showWarningMessage(
        `${path.basename(scriptPath)} already exists.`,
        { modal: true },
        "Replace",
      );
      if (c !== "Replace") {
        return;
      }
    }
    const script = generateProjectScript({
      name,
      scriptPath,
      location,
      device,
      hdl: lang.value,
      origin,
      files,
      root,
    });
    await fs.mkdir(base, { recursive: true });
    await fs.writeFile(scriptPath, script, "utf8");
    const prjx = await this.runScript(scriptPath, `Create project ${name}`);
    if (!prjx) {
      return;
    }
    await this.offerGitIgnore(base, location);
    if (!vscode.workspace.getWorkspaceFolder(vscode.Uri.file(base))) {
      await this.offerOpen(base, name, scriptPath);
      return;
    }
    const choice = await vscode.window.showInformationMessage(
      `Created Libero project ${name}. ${path.basename(scriptPath)} rebuilds it from scratch; keep it in version control.`,
      "Open Script",
    );
    if (choice) {
      await vscode.window.showTextDocument(vscode.Uri.file(scriptPath));
    }
  }

  /**
   * The folder that holds the new project's script, with the project in its build/<name>.
   * `fresh`: a new folder <parent>/<name>, made for this project. From the
   * libero.newProject.folder setting when set, else the user's choice.
   */
  private async pickHome(name: string, title: string): Promise<{ home: string; fresh: boolean } | undefined> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const setting = vscode.workspace.getConfiguration("libero").get<string>("newProject.folder", "");
    if (setting.trim()) {
      const parent = resolveFolderSetting(setting, {
        home: os.homedir(),
        workspaceFolder: folders[0]?.uri.fsPath,
      });
      if (!parent) {
        void vscode.window.showErrorMessage(
          `The libero.newProject.folder setting (${setting}) needs an open folder to resolve against.`,
        );
        return undefined;
      }
      return this.freshHome(parent, name);
    }

    type Choice = vscode.QuickPickItem & {
      pick: () => Promise<{ home: string; fresh: boolean } | undefined>;
    };
    const holds = (dir: string) =>
      this.service.state.candidates
        .filter((p) => (p + path.sep).startsWith(dir + path.sep))
        .map((p) => path.basename(p, ".prjx"));
    const items: Choice[] = [
      {
        label: `$(new-folder) New folder ${name}…`,
        detail: `Choose where; ${name}/ gets the script and build/${name}/. The project starts with no files.`,
        pick: async () => {
          const parent = await this.chooseFolder(`Create the folder ${name} in`);
          return parent ? this.freshHome(parent, name) : undefined;
        },
      },
      ...folders.map((f): Choice => {
        const projects = holds(f.uri.fsPath);
        return {
          label: `$(root-folder) ${f.name}`,
          description: f.uri.fsPath,
          detail:
            projects.length > 0
              ? `Already holds ${projects.join(", ")}; the new project goes in build/${name}/ inside it.`
              : `Script here, project in build/${name}/; offers this folder's sources.`,
          pick: async () => ({ home: f.uri.fsPath, fresh: false }),
        };
      }),
      {
        label: "$(folder-opened) Existing folder…",
        detail: `Script in that folder, project in its build/${name}/; offers that folder's sources.`,
        pick: async () => {
          const dir = await this.chooseFolder("Use this folder");
          return dir ? { home: dir, fresh: false } : undefined;
        },
      },
    ];
    const choice = await vscode.window.showQuickPick(items, {
      title,
      placeHolder: `Where should ${name} go? (Set libero.newProject.folder to skip this question.)`,
    });
    return choice?.pick();
  }

  /** <parent>/<name>, which must not exist yet or be empty. */
  private async freshHome(
    parent: string,
    name: string,
  ): Promise<{ home: string; fresh: boolean } | undefined> {
    const home = path.join(parent, name);
    const entries = await fs.readdir(home).catch(() => undefined);
    if (entries && entries.length > 0) {
      void vscode.window.showErrorMessage(
        `${home} already exists and is not empty. Choose another name or folder.`,
      );
      return undefined;
    }
    return { home, fresh: true };
  }

  private async chooseFolder(openLabel: string): Promise<string | undefined> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const start = folders[0]
      ? vscode.Uri.file(path.dirname(folders[0].uri.fsPath))
      : vscode.Uri.file(os.homedir());
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      defaultUri: start,
      openLabel,
    });
    return picked?.[0]?.fsPath;
  }

  /** After creating a project outside the workspace: open its folder. */
  private async offerOpen(base: string, name: string, scriptPath: string): Promise<void> {
    const c = await vscode.window.showInformationMessage(
      `Created Libero project ${name} in ${base}. ${path.basename(scriptPath)} rebuilds it from scratch; keep it in version control. Open the folder?`,
      "Open Folder",
      "Open in New Window",
      "Add to Workspace",
    );
    const uri = vscode.Uri.file(base);
    if (c === "Open Folder" || c === "Open in New Window") {
      await vscode.commands.executeCommand("vscode.openFolder", uri, {
        forceNewWindow: c === "Open in New Window",
      });
    } else if (c === "Add to Workspace") {
      const n = vscode.workspace.workspaceFolders?.length ?? 0;
      vscode.workspace.updateWorkspaceFolders(n, 0, { uri });
    }
  }

  /** Sources and constraints under `base`, outside existing Libero projects; undefined when cancelled. */
  private async pickFiles(base: string, title: string): Promise<NewProjectFile[] | undefined> {
    const found: NewProjectFile[] = [];
    for (const f of await findSourceFiles(base)) {
      const kind = await fileKind(f);
      if (kind) {
        found.push({ path: f, kind });
      }
    }
    if (found.length === 0) {
      return [];
    }
    const picked = await vscode.window.showQuickPick(
      found.map((f) => ({
        label: path.relative(base, f.path).split(path.sep).join("/"),
        description: KIND_LABEL[f.kind],
        picked: true,
        file: f,
      })),
      { title, canPickMany: true, placeHolder: "Files to add (all selected; untick to leave out)" },
    );
    return picked?.map((p) => p.file);
  }

  /** Runs a project script; returns the new .prjx after selecting it, or undefined on failure. */
  private async runScript(scriptPath: string, title: string): Promise<string | undefined> {
    const prjx = scriptProject(scriptPath, await fs.readFile(scriptPath, "utf8"));
    const out = await this.jobs.runScript({ title, script: generateScriptJob(scriptPath) });
    if (!out.ran) {
      if (out.reason === "busy") {
        void vscode.window.showWarningMessage("A Libero job is already running. Try again when it ends.");
      }
      return undefined;
    }
    if (!out.result.success || !prjx || !(await exists(prjx))) {
      const why = out.result.cancelled
        ? "Cancelled."
        : (out.result.parsed.messages.find((m) => m.severity === "error")?.message ??
          "The Libero job failed.");
      const left =
        prjx && (await exists(path.dirname(prjx)))
          ? ` ${path.dirname(prjx)} was left behind; delete it before trying again.`
          : "";
      void vscode.window
        .showErrorMessage(`Libero: project not created: ${why}${left}`, "Show Log")
        .then((c) => {
          if (c) {
            this.jobs.showLog();
          }
        });
      return undefined;
    }
    await this.service.select(prjx);
    return prjx;
  }

  /** Offers to keep the generated project folder out of git. */
  private async offerGitIgnore(base: string, location: string): Promise<void> {
    if (!(await exists(path.join(base, ".git")))) {
      return;
    }
    const entry = `/${path.relative(base, path.dirname(location)).split(path.sep).join("/")}/`;
    const file = path.join(base, ".gitignore");
    const text = await fs.readFile(file, "utf8").catch(() => "");
    if (text.split(/\r?\n/).some((l) => l.trim() === entry || l.trim() === entry.slice(1))) {
      return;
    }
    const c = await vscode.window.showInformationMessage(
      `Add ${entry} to .gitignore? The project folder is generated by the script.`,
      "Add",
      "Not Now",
    );
    if (c === "Add") {
      await fs.writeFile(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${entry}\n`, "utf8");
    }
  }

  private async recreate(uri?: vscode.Uri): Promise<void> {
    const scriptPath = uri?.fsPath ?? (await this.pickScript());
    if (!scriptPath) {
      return;
    }
    const prjx = scriptProject(scriptPath, await fs.readFile(scriptPath, "utf8"));
    if (!prjx) {
      void vscode.window.showErrorMessage(
        `${path.basename(scriptPath)} has no "# liberoext-project:" line naming the project it creates.`,
      );
      return;
    }
    const dir = path.dirname(prjx);
    if (await exists(dir)) {
      const sessions = await scanSessions(dir, prjx);
      if (sessions.open.length > 0) {
        void vscode.window.showErrorMessage(
          `The Libero GUI has ${path.basename(prjx)} open. Close it first.`,
        );
        return;
      }
      const c = await vscode.window.showWarningMessage(
        `Delete ${vscode.workspace.asRelativePath(dir)} and create the project again from ${path.basename(scriptPath)}?`,
        {
          modal: true,
          detail:
            "Everything in that folder is lost: build results, generated components and any files imported into it. Linked files are not touched.",
        },
        "Delete and Recreate",
      );
      if (c !== "Delete and Recreate") {
        return;
      }
      // The project watcher sees the .prjx go and come back; runScript selects it again.
      await fs.rm(dir, { recursive: true, force: true });
    }
    const made = await this.runScript(scriptPath, `Recreate project ${path.basename(prjx, ".prjx")}`);
    if (made) {
      void vscode.window.showInformationMessage(
        `Recreated ${path.basename(made, ".prjx")} from ${path.basename(scriptPath)}.`,
      );
    }
  }

  /** Workspace .tcl files with the project header; the active editor's first when it is one. */
  private async pickScript(): Promise<string | undefined> {
    const uris = await vscode.workspace.findFiles("**/*.tcl", EXCLUDE_GLOB, 500);
    const scripts: string[] = [];
    for (const u of uris) {
      const head = (await fs.readFile(u.fsPath, "utf8").catch(() => "")).slice(0, 2000);
      if (scriptProject(u.fsPath, head)) {
        scripts.push(u.fsPath);
      }
    }
    const activeFile = vscode.window.activeTextEditor?.document.uri.fsPath;
    if (activeFile && scripts.includes(activeFile)) {
      return activeFile;
    }
    if (scripts.length === 0) {
      void vscode.window.showInformationMessage(
        "No project script found. Libero: New Project writes one (create_<name>.tcl).",
      );
      return undefined;
    }
    if (scripts.length === 1) {
      return scripts[0];
    }
    const p = await vscode.window.showQuickPick(
      scripts.map((s) => ({ label: vscode.workspace.asRelativePath(s), value: s })),
      { placeHolder: "Project script to run" },
    );
    return p?.value;
  }

  private async changeDevice(): Promise<void> {
    const project = this.service.state.project;
    if (!project) {
      return;
    }
    const catalog = await this.loadCatalog();
    if (!catalog) {
      return;
    }
    const d = project.device;
    const current: NewProjectDevice = {
      family: d.family,
      die: externalDie(catalog, d.die),
      package: d.package,
      speed: d.speed,
      coreVoltage: d.coreVoltage,
      partRange: d.partRange,
    };
    const device = await pickDevice(catalog, `Change Device: ${project.name}`, current, d.family);
    if (!device) {
      return;
    }
    const same = (Object.keys(current) as Array<keyof NewProjectDevice>).every(
      (k) => current[k].toLowerCase() === device[k].toLowerCase(),
    );
    if (same) {
      void vscode.window.showInformationMessage("The device is unchanged.");
      return;
    }
    const c = await vscode.window.showWarningMessage(
      `Change ${project.name} to ${device.die} ${device.package} ${device.speed} ${device.partRange}${device.coreVoltage ? ` ${device.coreVoltage} V` : ""}?`,
      {
        modal: true,
        detail:
          "Libero may invalidate components and build results; regenerate components and run the flow again afterwards. Commit or back up the project first.",
      },
      "Change Device",
    );
    if (c !== "Change Device") {
      return;
    }
    await this.jobs.run({ title: "Change device", spec: setDeviceJob(project, device) });
  }
}
