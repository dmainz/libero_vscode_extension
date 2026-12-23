import {
  addFileJob,
  associateJob,
  buildJob,
  canImport,
  checkHdlJob,
  CONSTRAINT_TOOLS,
  DEFAULT_FOLDERS,
  exportJobSpec,
  findProgrammingJobs,
  PROGRAM_ACTIONS,
  type ProgramAction,
  FLOW_STEPS,
  formatModuleRef,
  hierarchyJob,
  kindForFile,
  preferredOrigin,
  removeFileJob,
  renamedPath,
  renameFileJob,
  rootChoicesForFile,
  parseHdl,
  setRootJob,
  activeAssociations,
  type AddableKind,
  type ConstraintTool,
  type ExportOptions,
  type FileOrigin,
  type FlowStepId,
  type LiberoProject,
  type ProjectFile,
  applicationDirs,
  findDesktopId,
  guiCommand,
  guiEnv,
  guiPassEnv,
} from "@libero/core";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { JobRunner } from "./jobRunner";
import type { ProjectService } from "./projectService";
import type { Node } from "./projectTree";

/** Command id → flow step. "libero.buildAll" runs every step through the export. */
export const FLOW_COMMANDS: Record<string, FlowStepId> = {
  "libero.synthesize": "synthesize",
  "libero.placeRoute": "placeRoute",
  "libero.verifyTiming": "verifyTiming",
  "libero.generateProgrammingData": "generateProgrammingData",
  "libero.generateBitstream": "generateProgrammingFile",
  "libero.exportProgrammingFile": "exportProgrammingFile",
};

const TOOL_LABELS: Record<ConstraintTool, string> = {
  synthesis: "Synthesis",
  placeAndRoute: "Place and Route",
  timing: "Timing Verification",
};

const KIND_LABELS: Record<AddableKind, string> = {
  hdl: "HDL source",
  tb_hdl: "Stimulus (testbench)",
  sdc: "Timing constraints (SDC)",
  io_pdc: "I/O constraints (PDC)",
  fp_pdc: "Floorplan constraints (PDC)",
  ndc: "Compile netlist constraints (NDC)",
  net_fdc: "Synplify netlist constraints (FDC)",
};

export function exportOptions(): ExportOptions {
  const c = vscode.workspace.getConfiguration("libero.export");
  return {
    formats: c.get<string[]>("formats"),
    components: c.get<string[]>("trustedFacilityComponents"),
  };
}

export function registerCommands(service: ProjectService, jobs: JobRunner): vscode.Disposable[] {
  const project = (): LiberoProject | undefined => {
    const p = service.state.project;
    if (!p) {
      void vscode.window.showInformationMessage("No Libero project is open.");
    }
    return p;
  };

  const build = (target: FlowStepId, explicitUpstream: boolean) => async () => {
    const p = project();
    if (!p) {
      return;
    }
    const step = FLOW_STEPS.find((s) => s.id === target)!;
    await jobs.run({
      title: explicitUpstream ? "Build to programming file" : step.label,
      spec: buildJob(p.prjxPath, p.name, target, { explicitUpstream, export: exportOptions() }),
    });
  };

  const disposables: vscode.Disposable[] = Object.entries(FLOW_COMMANDS).map(([id, step]) =>
    vscode.commands.registerCommand(id, build(step, false)),
  );

  disposables.push(
    vscode.commands.registerCommand("libero.buildAll", build("exportProgrammingFile", true)),
    vscode.commands.registerCommand("libero.cancelJob", () => jobs.cancel()),
    vscode.commands.registerCommand("libero.showJobLog", () => jobs.showLog()),

    vscode.commands.registerCommand("libero.buildHierarchy", async () => {
      const p = project();
      if (p) {
        await jobs.run({ title: "Build design hierarchy", spec: hierarchyJob(p) });
      }
    }),

    vscode.commands.registerCommand("libero.newFile", async () => {
      const p = project();
      if (!p) {
        return;
      }
      const kind = await pickKind();
      if (!kind) {
        return;
      }
      const origin = await pickOrigin(p, kind, true);
      if (!origin) {
        return;
      }
      const name = await vscode.window.showInputBox({
        prompt: `New ${KIND_LABELS[kind]} file name`,
        value: defaultName(kind),
        validateInput: (v) => (/^[\w.-]+$/.test(v) ? undefined : "A file name without folders"),
      });
      if (!name) {
        return;
      }
      let target: string | undefined;
      if (origin === "imported") {
        target = path.join(p.projectDir, DEFAULT_FOLDERS[kind], name);
      } else {
        const uri = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(path.join(path.dirname(p.projectDir), name)),
          title: "Where should the linked file live?",
        });
        target = uri?.fsPath;
      }
      if (!target) {
        return;
      }
      if (await exists(target)) {
        void vscode.window.showErrorMessage(`${target} already exists.`);
        return;
      }
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, template(kind, name), "utf8");
      const out = await jobs.run({ title: `Add ${name}`, spec: addFileJob(p, target, kind, origin) });
      if (out.ran && out.result.success) {
        await vscode.window.showTextDocument(vscode.Uri.file(target));
      } else {
        // Leave the new file in place so nothing typed is lost; say so.
        void vscode.window.showWarningMessage(`${name} was created on disk but not added to the project.`);
      }
    }),

    vscode.commands.registerCommand("libero.addExistingFile", async (uri?: vscode.Uri) => {
      const p = project();
      if (!p) {
        return;
      }
      const picked =
        uri?.scheme === "file"
          ? [uri]
          : await vscode.window.showOpenDialog({
              canSelectMany: true,
              title: "Add files to the Libero project",
            });
      for (const u of picked ?? []) {
        const kind = kindForFile(u.fsPath) ?? (await pickKind(path.basename(u.fsPath)));
        if (!kind) {
          continue;
        }
        const inside = !path.relative(p.projectDir, u.fsPath).startsWith("..");
        const origin: FileOrigin | undefined = inside ? "imported" : await pickOrigin(p, kind);
        if (!origin) {
          continue;
        }
        await jobs.run({
          title: `Add ${path.basename(u.fsPath)}`,
          spec: addFileJob(p, u.fsPath, kind, origin),
        });
      }
    }),

    vscode.commands.registerCommand("libero.removeFile", async (arg?: Node | vscode.Uri) => {
      const p = project();
      const f = p && (await fileFromArg(p, arg));
      if (!p || !f) {
        return;
      }
      const detail =
        f.origin === "linked"
          ? "The link is removed; the file stays where it is."
          : "The file is removed from the project and kept on disk.";
      const choice = await vscode.window.showWarningMessage(
        `Remove ${path.basename(f.path)} from ${p.name}?`,
        { modal: true, detail },
        "Remove",
      );
      if (choice === "Remove") {
        await jobs.run({ title: `Remove ${path.basename(f.path)}`, spec: removeFileJob(p, f) });
      }
    }),

    vscode.commands.registerCommand("libero.renameFile", async (arg?: Node | vscode.Uri) => {
      const p = project();
      const f = p && (await fileFromArg(p, arg));
      if (!p || !f) {
        return;
      }
      if (f.origin === "linked") {
        void vscode.window.showInformationMessage(
          "Linked files cannot be renamed here: rename the file and re-link it.",
        );
        return;
      }
      const newName = await vscode.window.showInputBox({
        prompt: `Rename ${path.basename(f.path)}`,
        value: path.basename(f.path),
        validateInput: (v) => (/^[\w.-]+$/.test(v) ? undefined : "A file name without folders"),
      });
      if (!newName || newName === path.basename(f.path)) {
        return;
      }
      if (await exists(renamedPath(f, newName))) {
        void vscode.window.showErrorMessage(`${newName} already exists.`);
        return;
      }
      await saveIfDirty(f.path);
      const out = await jobs.run({ title: `Rename to ${newName}`, spec: renameFileJob(p, f, newName) });
      if (out.ran && out.result.success) {
        // rename_file leaves a copy under the old name; the project now uses the new one.
        const created = renamedPath(f, newName);
        if (await exists(created)) {
          await fs.rm(f.path, { force: true });
          await vscode.window.showTextDocument(vscode.Uri.file(created));
        }
      }
    }),

    vscode.commands.registerCommand("libero.setRoot", async () => {
      const p = project();
      if (!p) {
        return;
      }
      const current = p.activeRoot ? formatModuleRef(p.activeRoot) : "";
      const isGenerated = (file: string) => p.files.find((f) => f.path === file)?.generated ?? false;
      const items = [...p.modules]
        .sort((a, b) => Number(isGenerated(a.file)) - Number(isGenerated(b.file)))
        .map((m) => ({
          label: m.ref.module,
          description: formatModuleRef(m.ref) === current ? "current root" : m.ref.library,
          detail: vscode.workspace.asRelativePath(m.file),
          ref: m.ref,
        }));
      if (items.length === 0) {
        void vscode.window.showInformationMessage(
          "No modules known yet. Run 'Libero: Build Design Hierarchy' first.",
        );
        return;
      }
      const choice = await vscode.window.showQuickPick(items, { placeHolder: "Select the root module" });
      if (choice) {
        await jobs.run({ title: `Set root to ${choice.label}`, spec: setRootJob(p, choice.ref) });
      }
    }),

    vscode.commands.registerCommand("libero.checkHdlFile", async (arg?: Node | vscode.Uri) => {
      const p = project();
      const f = p && (await hdlFileFromArg(p, arg));
      if (!p || !f) {
        return;
      }
      await saveIfDirty(f.path);
      await jobs.run({ title: `Check HDL ${path.basename(f.path)}`, spec: checkHdlJob(p, f.path) });
    }),

    vscode.commands.registerCommand("libero.setRootFromFile", async (arg?: Node | vscode.Uri) => {
      const p = project();
      const f = p && (await hdlFileFromArg(p, arg));
      if (!p || !f) {
        return;
      }
      await saveIfDirty(f.path);
      const text = await fs.readFile(f.path, "utf8").catch(() => "");
      const refs = rootChoicesForFile(
        p,
        f.path,
        parseHdl(text, f.path).map((m) => m.name),
      );
      if (refs.length === 0) {
        void vscode.window.showWarningMessage(`${path.basename(f.path)} declares no module or entity.`);
        return;
      }
      const current = p.activeRoot ? formatModuleRef(p.activeRoot) : "";
      const ref =
        refs.length === 1
          ? refs[0]!
          : (
              await vscode.window.showQuickPick(
                refs.map((r) => ({
                  label: r.module,
                  description: formatModuleRef(r) === current ? "current root" : r.library,
                  ref: r,
                })),
                { placeHolder: `${path.basename(f.path)} declares several modules; which one is the root?` },
              )
            )?.ref;
      if (ref) {
        await jobs.run({ title: `Set root to ${ref.module}`, spec: setRootJob(p, ref) });
      }
    }),

    vscode.commands.registerCommand("libero.associateConstraint", async (arg?: Node | vscode.Uri) => {
      const p = project();
      if (!p) {
        return;
      }
      if (!p.activeRoot) {
        void vscode.window.showErrorMessage("Set a root module before associating constraints.");
        return;
      }
      const f = await fileFromArg(p, arg, (x) => x.category === "constraint");
      if (!f) {
        return;
      }
      const assoc = activeAssociations(p);
      const applicable = CONSTRAINT_TOOLS.filter((t) => toolAccepts(t, f.kind));
      if (applicable.length === 0) {
        void vscode.window.showInformationMessage(
          `${path.basename(f.path)} (${f.kind}) is used by Compile Netlist; associate it in the Libero GUI.`,
        );
        return;
      }
      const picks = await vscode.window.showQuickPick(
        applicable.map((t) => ({ label: TOOL_LABELS[t], tool: t, picked: assoc[t].includes(f.path) })),
        { canPickMany: true, placeHolder: `Tools that use ${path.basename(f.path)}` },
      );
      if (!picks) {
        return;
      }
      const wanted = new Set(picks.map((x) => x.tool));
      for (const t of applicable) {
        const has = assoc[t].includes(f.path);
        if (has === wanted.has(t)) {
          continue;
        }
        const files = has ? assoc[t].filter((x) => x !== f.path) : [...assoc[t], f.path];
        const out = await jobs.run({
          title: `${has ? "Detach" : "Attach"} ${path.basename(f.path)} ${has ? "from" : "to"} ${TOOL_LABELS[t]}`,
          spec: associateJob(service.state.project ?? p, t, files),
        });
        if (!out.ran || !out.result.success) {
          break;
        }
      }
    }),

    vscode.commands.registerCommand("libero.openInLibero", async () => {
      const p = project();
      const install = service.state.install;
      if (!p) {
        return;
      }
      if (!install) {
        void vscode.window.showErrorMessage("No Libero install found. Set libero.installPath.");
        return;
      }
      if (jobs.running) {
        void vscode.window.showWarningMessage(
          "Wait for the running Libero job to finish before opening the GUI.",
        );
        return;
      }
      const env = guiEnv(process.env);
      const license = vscode.workspace.getConfiguration("libero").get<string>("licenseFile");
      if (license) {
        env.LM_LICENSE_FILE = license;
      }
      // Not in the Tcl reference; confirmed with 2026.1 (docs/spikes/M1-batch-jobs.md).
      const direct = () => {
        const child = spawn(install.libero, [p.prjxPath], {
          cwd: p.projectDir,
          env,
          detached: true,
          stdio: "ignore",
        });
        child.on("error", (e) => void vscode.window.showErrorMessage(`Could not start Libero: ${e.message}`));
        child.unref();
      };
      // On Linux the systemd user manager starts the GUI, so the desktop does not file its
      // window under VS Code's dock icon (see core/src/libero/guiLaunch.ts).
      const systemdRun = process.platform === "linux" ? await onPath("systemd-run") : undefined;
      if (systemdRun) {
        const cmd = guiCommand(install.libero, [p.prjxPath], {
          systemdRun,
          desktopId: await findDesktopId(install.libero, applicationDirs(process.env, os.homedir())),
          unique: `${process.pid}${Date.now()}`,
          cwd: p.projectDir,
          setenv: guiPassEnv(env),
        });
        // If systemd-run cannot start the service, start the GUI directly (once).
        let fellBack = false;
        const fallBack = () => {
          if (!fellBack) {
            fellBack = true;
            direct();
          }
        };
        const launcher = spawn(cmd.command, cmd.args, { env, stdio: "ignore" });
        launcher.on("error", fallBack);
        launcher.on("exit", (code) => {
          if (code !== 0) {
            fallBack();
          }
        });
      } else {
        direct();
      }
      void vscode.window.setStatusBarMessage(`Opening ${p.name} in Libero…`, 5000);
    }),

    vscode.commands.registerCommand("libero.exportProgrammingJob", async () => {
      const p = project();
      if (p) {
        await exportProgrammingJob(jobs, p);
      }
    }),

    vscode.commands.registerCommand("libero.programDevice", async () => {
      const p = project();
      if (!p) {
        return;
      }
      let found = await findProgrammingJobs(p.projectDir);
      if (found.length === 0) {
        const c = await vscode.window.showWarningMessage(
          "No FlashPro Express programming job found in the build output.",
          {
            modal: true,
            detail: "Export one from the current build? This needs up-to-date programming data.",
          },
          "Export Job",
        );
        if (c !== "Export Job" || !(await exportProgrammingJob(jobs, p))) {
          return;
        }
        found = await findProgrammingJobs(p.projectDir);
      }
      const job = found[0];
      if (!job) {
        void vscode.window.showErrorMessage("Libero reported success but no programming job was written.");
        return;
      }
      const action = await pickAction(`${path.basename(job.path)}, exported ${job.mtime.toLocaleString()}`);
      if (!action) {
        return;
      }
      if (action === "ERASE") {
        const ok = await vscode.window.showWarningMessage(
          `Erase the ${p.device.die} on the connected board?`,
          { modal: true },
          "Erase",
        );
        if (ok !== "Erase") {
          return;
        }
      }
      const programmer =
        vscode.workspace.getConfiguration("libero").get<string>("program.programmer") || undefined;
      await jobs.program({
        title: `${ACTION_LABELS[action]} ${p.device.die}`,
        spec: { jobFile: job.path, device: p.device.die, action, programmer },
      });
    }),
  );
  return disposables;
}

const ACTION_LABELS: Record<ProgramAction, string> = { PROGRAM: "Program", VERIFY: "Verify", ERASE: "Erase" };
const ACTION_DETAILS: Record<ProgramAction, string> = {
  PROGRAM: "Program the device with the job's bitstream",
  VERIFY: "Compare the device with the job's bitstream",
  ERASE: "Erase the device",
};

async function pickAction(jobInfo: string): Promise<ProgramAction | undefined> {
  const items = PROGRAM_ACTIONS.map((a) => ({
    label: ACTION_LABELS[a],
    description: ACTION_DETAILS[a],
    action: a,
  }));
  return (await vscode.window.showQuickPick(items, { placeHolder: `Action for ${jobInfo}` }))?.action;
}

/** Libero job: export a FlashPro Express job. True on success. */
async function exportProgrammingJob(jobs: JobRunner, p: LiberoProject): Promise<boolean> {
  if (!p.activeRoot) {
    void vscode.window.showErrorMessage("The project has no root module. Set one and build first.");
    return false;
  }
  const components = vscode.workspace
    .getConfiguration("libero.export")
    .get<string[]>("trustedFacilityComponents");
  const out = await jobs.run({
    title: "Export programming job",
    spec: exportJobSpec(p, { components }),
    hint: "Exporting a job needs up-to-date programming data: run Build to Programming File first.",
  });
  return out.ran && out.result.success;
}

/**
 * Which constraint kinds each tool takes. SDC: all three (Tcl reference 21.2.1 example);
 * PDC: place and route; FDC (Synplify netlist constraints): synthesis. NDC files are read by
 * Compile Netlist (help 10.1.4), which this extension does not associate yet.
 */
function toolAccepts(tool: ConstraintTool, kind: string): boolean {
  switch (tool) {
    case "synthesis":
      return kind === "sdc" || kind === "net_fdc";
    case "placeAndRoute":
      return kind === "sdc" || kind === "io_pdc" || kind === "fp_pdc";
    case "timing":
      return kind === "sdc";
  }
}

async function fileFromArg(
  p: LiberoProject,
  arg: Node | vscode.Uri | undefined,
  filter: (f: ProjectFile) => boolean = (f) => !f.generated,
): Promise<ProjectFile | undefined> {
  const uri =
    arg instanceof vscode.Uri ? arg : (arg?.resourceUri ?? vscode.window.activeTextEditor?.document.uri);
  const match = uri && p.files.find((f) => f.path === uri.fsPath && filter(f));
  if (match) {
    return match;
  }
  const items = p.files.filter(filter).map((f) => ({
    label: path.basename(f.path),
    description: vscode.workspace.asRelativePath(f.path),
    file: f,
  }));
  return (await vscode.window.showQuickPick(items, { placeHolder: "Select a project file" }))?.file;
}

/** A user HDL file of the project from a tree node, an explorer or editor URI, or a pick. */
async function hdlFileFromArg(
  p: LiberoProject,
  arg: Node | vscode.Uri | undefined,
): Promise<ProjectFile | undefined> {
  const uri =
    arg instanceof vscode.Uri ? arg : (arg?.resourceUri ?? vscode.window.activeTextEditor?.document.uri);
  if (uri && !p.files.some((f) => f.path === uri.fsPath)) {
    const c = await vscode.window.showWarningMessage(
      `${path.basename(uri.fsPath)} is not in ${p.name}. Add it to the project first.`,
      "Add File to Project…",
    );
    if (c) {
      await vscode.commands.executeCommand("libero.addExistingFile", uri);
    }
    return undefined;
  }
  return fileFromArg(p, arg, (f) => !f.generated && (f.category === "hdl" || f.category === "stimulus"));
}

async function pickKind(name?: string): Promise<AddableKind | undefined> {
  const items = (Object.keys(KIND_LABELS) as AddableKind[]).map((k) => ({
    label: KIND_LABELS[k],
    fileKind: k,
  }));
  return (
    await vscode.window.showQuickPick(items, { placeHolder: name ? `What is ${name}?` : "Kind of file" })
  )?.fileKind;
}

async function pickOrigin(
  p: LiberoProject,
  kind: AddableKind,
  newFile = false,
): Promise<FileOrigin | undefined> {
  const preferred = preferredOrigin(p);
  if (!canImport(kind)) {
    return "linked";
  }
  const items: Array<{ label: string; description: string; origin: FileOrigin }> = newFile
    ? [
        {
          label: "In the project folder",
          description: `create it in ${DEFAULT_FOLDERS[kind]}${path.sep}`,
          origin: "imported",
        },
        {
          label: "Somewhere else",
          description: "choose a folder; the project links to it",
          origin: "linked",
        },
      ]
    : [
        { label: "Import", description: "copy into the project folder", origin: "imported" },
        { label: "Link", description: "keep the file where it is", origin: "linked" },
      ];
  items.sort((a) => (a.origin === preferred ? -1 : 1));
  items[0]!.description += " (how this project holds its files)";
  return (
    await vscode.window.showQuickPick(items, {
      placeHolder: newFile ? "Where should the new file go?" : "Import or link?",
    })
  )?.origin;
}

function defaultName(kind: AddableKind): string {
  return {
    hdl: "new_module.v",
    tb_hdl: "new_tb.v",
    sdc: "timing.sdc",
    io_pdc: "io.pdc",
    fp_pdc: "floorplan.pdc",
    ndc: "netlist.ndc",
    net_fdc: "netlist.fdc",
  }[kind];
}

function template(kind: AddableKind, name: string): string {
  const base = path.basename(name, path.extname(name));
  const ext = path.extname(name).toLowerCase();
  if ((kind === "hdl" || kind === "tb_hdl") && (ext === ".vhd" || ext === ".vhdl")) {
    return `library ieee;\nuse ieee.std_logic_1164.all;\n\nentity ${base} is\nend entity;\n\narchitecture rtl of ${base} is\nbegin\nend architecture;\n`;
  }
  if (kind === "hdl" || kind === "tb_hdl") {
    return `module ${base} (\n);\n\nendmodule\n`;
  }
  return "";
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function saveIfDirty(file: string) {
  const doc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === file);
  if (doc?.isDirty) {
    await doc.save();
  }
}

/** Absolute path of an executable on PATH, if any. */
async function onPath(name: string): Promise<string | undefined> {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, name);
    try {
      await fs.access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Not here.
    }
  }
  return undefined;
}
