import * as path from "node:path";
import { MARKER, stepCall, stepProc, type JobSpec } from "../libero/job";
import { DEFAULT_FOLDERS, canImport, type AddableKind } from "../libero/projectJobs";
import { tclCommand, tclWord } from "../libero/tcl";
import type { FileOrigin, LiberoProject } from "./model";

/**
 * New projects from a script kept in the repository (M9). Verified against Libero 2026.1
 * (docs/spikes/M9-new-projects.md):
 *  - new_project needs a -location that does not exist; it takes the part table's die and
 *    package names and stores Libero's internal ones.
 *  - -use_relative_path 1 also needs -linked_files_root_dir_env (an environment variable), so
 *    linked files are stored as absolute paths. The project folder is generated, so that is
 *    harmless: the script, not the .prjx, is what goes into version control.
 *  - create_links, build_design_hierarchy, set_root and organize_tool_files work right after
 *    new_project in the same batch run.
 *  - set_device changes die, package, speed, voltage and range of a saved project (not family).
 */

export interface NewProjectDevice {
  family: string;
  die: string;
  package: string;
  speed: string;
  /** Empty: Libero's default for the die. */
  coreVoltage: string;
  partRange: string;
}

export interface NewProjectFile {
  path: string;
  kind: AddableKind;
}

export interface NewProjectSpec {
  name: string;
  /** Absolute path of the script; paths under its folder are written relative to it. */
  scriptPath: string;
  /** Absolute project folder; must not exist yet. */
  location: string;
  device: NewProjectDevice;
  hdl: "VERILOG" | "VHDL";
  origin: FileOrigin;
  files: NewProjectFile[];
  /** Root module, "top" or "top::work"; omitted when the user sets it later. */
  root?: string;
}

/** Header line naming the project the script creates, relative to the script. */
export const SCRIPT_TAG = "liberoext-project:";

/** Constraint kinds each tool gets by default, as the Libero GUI associates new files. */
const TOOL_KINDS: Array<[string, AddableKind[]]> = [
  ["SYNTHESIZE", ["sdc", "ndc", "net_fdc"]],
  ["PLACEROUTE", ["sdc", "io_pdc", "fp_pdc"]],
  ["VERIFYTIMING", ["sdc"]],
];

const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** Problems with a project name, or undefined when Libero accepts it. */
export function checkProjectName(name: string): string | undefined {
  if (!NAME.test(name)) {
    return "Use a letter first, then letters, digits or underscores.";
  }
  return undefined;
}

/** How a file is added: imported unless Libero cannot import its kind (ndc, net_fdc). */
export function fileOrigin(kind: AddableKind, preferred: FileOrigin): FileOrigin {
  return preferred === "imported" && canImport(kind) ? "imported" : "linked";
}

/** The Tcl script that creates the project; meant to be kept and edited by the user. */
export function generateProjectScript(spec: NewProjectSpec): string {
  const problem = checkProjectName(spec.name);
  if (problem) {
    throw new Error(`Project name "${spec.name}": ${problem}`);
  }
  const base = path.dirname(spec.scriptPath);
  const where = (p: string) => scriptRelative(base, p);
  const prjx = path.join(spec.location, `${spec.name}.prjx`);
  const d = spec.device;
  const lines = [
    "# libero-tcl: project",
    `# Creates the Libero project "${spec.name}" from the files in this repository.`,
    "# Keep this script under version control and leave the project folder out of it;",
    "# run it again to rebuild the project from scratch (the folder must not exist):",
    `#   libero script:${path.basename(spec.scriptPath)}`,
    `# ${SCRIPT_TAG} ${toSlash(path.relative(base, prjx))}`,
    "",
    "set root [file dirname [file normalize [info script]]]",
    `set project_dir ${where(spec.location)}`,
    "",
    multiLine("new_project", [
      ["name", tclWord(spec.name)],
      ["location", "$project_dir"],
      ["family", tclWord(d.family)],
      ["die", tclWord(d.die)],
      ["package", tclWord(d.package)],
      ["speed", tclWord(d.speed)],
      ...(d.coreVoltage ? ([["die_voltage", tclWord(d.coreVoltage)]] as Array<[string, string]>) : []),
      ["part_range", tclWord(d.partRange)],
      ["hdl", tclWord(spec.hdl)],
    ]),
  ];

  if (spec.files.length > 0) {
    lines.push("");
    for (const f of spec.files) {
      const origin = fileOrigin(f.kind, spec.origin);
      const cmd = origin === "linked" ? "create_links" : "import_files";
      lines.push(`${cmd} -${addFlag(f.kind)} ${where(f.path)}`);
    }
  }
  const hasHdl = spec.files.some((f) => f.kind === "hdl" || f.kind === "tb_hdl");
  if (hasHdl) {
    lines.push("build_design_hierarchy");
  }
  if (spec.root) {
    const root = spec.root.includes("::") ? spec.root : `${spec.root}::work`;
    lines.push(tclCommand("set_root", [["module", root]]));
    for (const [tool, kinds] of TOOL_KINDS) {
      const files = spec.files.filter((f) => kinds.includes(f.kind));
      if (files.length === 0) {
        continue;
      }
      const args = files.map((f) => `-file ${registeredPath(spec, f, where)}`).join(" ");
      lines.push(
        `organize_tool_files -tool {${tool}} ${args} -module ${tclWord(root)} -input_type {constraint}`,
      );
    }
  }
  lines.push("", "save_project", "");
  return lines.join("\n");
}

/** The project the script creates, from its header line (absolute .prjx path). */
export function scriptProject(scriptPath: string, text: string): string | undefined {
  for (const line of text.split(/\r?\n/, 12)) {
    const i = line.indexOf(SCRIPT_TAG);
    if (line.trimStart().startsWith("#") && i >= 0) {
      const rel = line.slice(i + SCRIPT_TAG.length).trim();
      return rel ? path.resolve(path.dirname(scriptPath), rel) : undefined;
    }
  }
  return undefined;
}

/**
 * Runs a project script inside the job frame (markers, close on failure). The script saves the
 * project itself; the frame only closes it.
 */
export function generateScriptJob(scriptPath: string): string {
  const lines = [
    "# Generated by the Libero VS Code extension. Changes here are not kept.",
    ...stepProc(["catch {close_project -save 0}"]),
    `puts "${MARKER} job-begin"`,
    ...stepCall({ name: "create-project", tcl: [`source ${tclWord(toSlash(scriptPath))}`] }),
    "close_project -save 0",
    `puts "${MARKER} job-done"`,
    "",
  ];
  return lines.join("\n");
}

/** set_device on a saved project; family stays (Libero cannot change it). */
export function setDeviceJob(project: LiberoProject, device: NewProjectDevice): JobSpec {
  const args: Array<[string, string]> = [
    ["family", device.family],
    ["die", device.die],
    ["package", device.package],
    ["speed", device.speed],
    ...(device.coreVoltage ? ([["die_voltage", device.coreVoltage]] as Array<[string, string]>) : []),
    ["part_range", device.partRange],
  ];
  return {
    prjxPath: project.prjxPath,
    steps: [{ name: "set-device", tcl: [tclCommand("set_device", args)] }],
  };
}

/** A .pdc with floorplan commands is a floorplan constraint, otherwise an I/O constraint. */
export function pdcKind(text: string): "io_pdc" | "fp_pdc" {
  return /^\s*(define_region|assign_region|undefine_region|unassign_macro_from_region|move_region)\b/m.test(
    text,
  )
    ? "fp_pdc"
    : "io_pdc";
}

/** -flag of create_links and import_files for each kind (21.3.21, 21.3.59). */
function addFlag(kind: AddableKind): string {
  const flags: Record<AddableKind, string> = {
    hdl: "hdl_source",
    tb_hdl: "stimulus",
    sdc: "sdc",
    io_pdc: "io_pdc",
    fp_pdc: "fp_pdc",
    ndc: "ndc",
    net_fdc: "net_fdc",
  };
  return flags[kind];
}

/** Where the project holds a file after it is added: its own path when linked, else the import folder. */
function registeredPath(spec: NewProjectSpec, f: NewProjectFile, where: (p: string) => string): string {
  if (fileOrigin(f.kind, spec.origin) === "linked") {
    return where(f.path);
  }
  const rel = toSlash(path.join(DEFAULT_FOLDERS[f.kind], path.basename(f.path)));
  return `[file join $project_dir ${tclWord(rel)}]`;
}

/** `[file join $root {rel}]` for paths under the script's folder, else the absolute path. */
function scriptRelative(base: string, p: string): string {
  const rel = path.relative(base, p);
  if (rel === "") {
    return "$root";
  }
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
    return `[file join $root ${tclWord(toSlash(rel))}]`;
  }
  return tclWord(toSlash(p));
}

function multiLine(cmd: string, args: Array<[string, string]>): string {
  return [cmd, ...args.map(([f, v]) => `    -${f} ${v}`)].join(" \\\n");
}

function toSlash(p: string): string {
  return p.replace(/\\/g, "/");
}

/**
 * The folder the `libero.newProject.folder` setting names, as an absolute path: `~` is the
 * home folder, `${workspaceFolder}` the first workspace folder, and a relative path is taken
 * from the first workspace folder. Undefined when empty, or relative with no workspace open.
 */
export function resolveFolderSetting(
  value: string | undefined,
  context: { home: string; workspaceFolder?: string },
): string | undefined {
  let v = (value ?? "").trim();
  if (!v) {
    return undefined;
  }
  if (v.includes("${workspaceFolder}")) {
    if (!context.workspaceFolder) {
      return undefined;
    }
    v = v.split("${workspaceFolder}").join(context.workspaceFolder);
  }
  if (v === "~" || v.startsWith("~/") || v.startsWith("~\\")) {
    v = path.join(context.home, v.slice(1));
  }
  if (path.isAbsolute(v)) {
    return path.normalize(v);
  }
  return context.workspaceFolder ? path.join(context.workspaceFolder, v) : undefined;
}
