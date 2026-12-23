import * as path from "node:path";
import type { ConstraintTool, FileOrigin, LiberoProject, ModuleRef, ProjectFile } from "../project/model";
import { formatModuleRef } from "../project/reader";
import type { JobSpec } from "./job";
import { tclCommand } from "./tcl";

/**
 * Jobs that change the project's file list, root and constraint associations.
 * Commands and behaviour verified against Libero 2026.1 (docs/spikes/M1-batch-jobs.md):
 *  - create_links / import_files register a file; import_files copies a file from outside the
 *    project into it, and registers a file already in the project in place.
 *  - delete_files removes an imported file from the project (from disk only with -from_disk TRUE);
 *    unlink_files removes a linked file.
 *  - rename_file registers a copy under the new name; the old file stays on disk.
 *  - organize_tool_files REPLACES the tool's file list; `-file {}` clears it.
 *  - set_root accepts "top" and "top::work".
 */

export type AddableKind = "hdl" | "tb_hdl" | "sdc" | "io_pdc" | "fp_pdc" | "ndc" | "net_fdc";

/** -flag for each kind in create_links (21.3.21) and import_files (21.3.59). */
const LINK_FLAGS: Record<AddableKind, string> = {
  hdl: "hdl_source",
  tb_hdl: "stimulus",
  sdc: "sdc",
  io_pdc: "io_pdc",
  fp_pdc: "fp_pdc",
  ndc: "ndc",
  net_fdc: "net_fdc",
};
/** import_files has no -ndc or -net_fdc in 2026.1. */
const IMPORT_FLAGS: Partial<Record<AddableKind, string>> = {
  hdl: "hdl_source",
  tb_hdl: "stimulus",
  sdc: "sdc",
  io_pdc: "io_pdc",
  fp_pdc: "fp_pdc",
};

/** Where Libero keeps imported files of each kind (folder under the project). */
export const DEFAULT_FOLDERS: Record<AddableKind, string> = {
  hdl: "hdl",
  tb_hdl: "stimulus",
  sdc: "constraint",
  io_pdc: path.join("constraint", "io"),
  fp_pdc: path.join("constraint", "fp"),
  ndc: "constraint",
  net_fdc: "constraint",
};

export const TOOL_NAMES: Record<ConstraintTool, string> = {
  synthesis: "SYNTHESIZE",
  placeAndRoute: "PLACEROUTE",
  timing: "VERIFYTIMING",
};

/** Guess the kind from a file name; undefined when it is ambiguous or unknown. */
export function kindForFile(file: string, stimulus = false): AddableKind | undefined {
  const ext = path.extname(file).toLowerCase();
  if ([".v", ".sv", ".vh", ".svh", ".vhd", ".vhdl"].includes(ext)) {
    return stimulus ? "tb_hdl" : "hdl";
  }
  if (ext === ".sdc") {
    return "sdc";
  }
  if (ext === ".ndc") {
    return "ndc";
  }
  if (ext === ".fdc") {
    return "net_fdc";
  }
  return undefined; // .pdc: io_pdc or fp_pdc, the user decides
}

/**
 * How the project holds the user's own files: linked when every non-generated source and
 * constraint is linked, otherwise imported (Libero's default).
 */
export function preferredOrigin(project: LiberoProject): FileOrigin {
  const own = project.files.filter(
    (f) => !f.generated && (f.category === "hdl" || f.category === "stimulus" || f.category === "constraint"),
  );
  return own.length > 0 && own.every((f) => f.origin === "linked") ? "linked" : "imported";
}

export function canImport(kind: AddableKind): boolean {
  return kind in IMPORT_FLAGS;
}

export function addFileJob(
  project: LiberoProject,
  file: string,
  kind: AddableKind,
  origin: FileOrigin,
): JobSpec {
  const flag = origin === "linked" ? LINK_FLAGS[kind] : IMPORT_FLAGS[kind];
  if (!flag) {
    throw new Error(`Libero cannot import ${kind} files; link them instead.`);
  }
  const cmd = origin === "linked" ? "create_links" : "import_files";
  const tcl = [tclCommand(cmd, [[flag, slash(file)]])];
  if (kind === "hdl" || kind === "tb_hdl") {
    tcl.push("build_design_hierarchy");
  }
  return { prjxPath: project.prjxPath, steps: [{ name: "add-file", tcl }] };
}

export function removeFileJob(project: LiberoProject, file: ProjectFile, deleteFromDisk = false): JobSpec {
  const tcl =
    file.origin === "linked"
      ? [tclCommand("unlink_files", [["file", slash(file.path)]])]
      : [
          tclCommand("delete_files", [
            ["file", slash(file.path)],
            ["from_disk", deleteFromDisk],
          ]),
        ];
  if (file.category === "hdl" || file.category === "stimulus") {
    tcl.push("build_design_hierarchy");
  }
  return { prjxPath: project.prjxPath, steps: [{ name: "remove-file", tcl }] };
}

/**
 * Rename an imported file. rename_file registers a copy; the caller deletes the old file from
 * disk after the job succeeds (see renamedPath). Linked files are not supported: rename_file
 * would create the copy inside the project and turn the file into an imported one.
 */
export function renameFileJob(project: LiberoProject, file: ProjectFile, newName: string): JobSpec {
  if (file.origin === "linked") {
    throw new Error("Renaming linked files is not supported; rename the file and re-link it.");
  }
  if (newName.includes("/") || newName.includes("\\")) {
    throw new Error("The new name must be a file name, not a path.");
  }
  const tcl = [
    tclCommand("rename_file", [
      ["file", slash(file.path)],
      ["target", newName],
    ]),
  ];
  if (file.category === "hdl" || file.category === "stimulus") {
    tcl.push("build_design_hierarchy");
  }
  return { prjxPath: project.prjxPath, steps: [{ name: "rename-file", tcl }] };
}

/** Where rename_file puts the new file: next to the old one (verified for hdl/). */
export function renamedPath(file: ProjectFile, newName: string): string {
  return path.join(path.dirname(file.path), newName);
}

export function setRootJob(project: LiberoProject, root: ModuleRef): JobSpec {
  return {
    prjxPath: project.prjxPath,
    steps: [
      {
        name: "set-root",
        tcl: ["build_design_hierarchy", tclCommand("set_root", [["module", formatModuleRef(root)]])],
      },
    ],
  };
}

/** Checks one project HDL file with Libero's check_hdl (help 21.3.11: absolute path, file in the project). */
export function checkHdlJob(project: LiberoProject, file: string): JobSpec {
  return {
    prjxPath: project.prjxPath,
    steps: [{ name: "check-hdl", tcl: [tclCommand("check_hdl", [["file", file]])] }],
  };
}

/**
 * Modules a file defines that can become the root: those Libero's last hierarchy build placed
 * in the file, else the names declared in its text (`declared`, from parseHdl) in library work.
 */
export function rootChoicesForFile(project: LiberoProject, file: string, declared: string[]): ModuleRef[] {
  const known = project.modules.filter((m) => m.file === file).map((m) => m.ref);
  if (known.length > 0) {
    return known;
  }
  return [...new Set(declared)].map((module) => ({ module, library: "work" }));
}

export function hierarchyJob(project: LiberoProject): JobSpec {
  return {
    prjxPath: project.prjxPath,
    steps: [{ name: "build-hierarchy", tcl: ["build_design_hierarchy"] }],
  };
}

/** Replace the constraint files a tool uses for the active root. */
export function associateJob(project: LiberoProject, tool: ConstraintTool, files: string[]): JobSpec {
  if (!project.activeRoot) {
    throw new Error("The project has no root module; set one first.");
  }
  const tcl = tclCommand("organize_tool_files", [
    ["tool", TOOL_NAMES[tool]],
    ["file", files.length > 0 ? files.map(slash) : [""]],
    ["module", formatModuleRef(project.activeRoot)],
    ["input_type", "constraint"],
  ]);
  return { prjxPath: project.prjxPath, steps: [{ name: `associate-${TOOL_NAMES[tool]}`, tcl: [tcl] }] };
}

function slash(p: string): string {
  return p.replace(/\\/g, "/");
}
