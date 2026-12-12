import { programStepLabel } from "./program";
import type { JobSpec, JobStep } from "./job";
import { tclCommand } from "./tcl";

/**
 * Flow steps mapped one-to-one onto Libero tools (run_tool -name, Tcl reference 21.3.78),
 * plus the programming-file export (export_bitstream_file, 21.3.32).
 */
export type FlowStepId =
  | "synthesize"
  | "placeRoute"
  | "verifyTiming"
  | "generateProgrammingData"
  | "generateProgrammingFile"
  | "exportProgrammingFile";

export interface FlowStep {
  id: FlowStepId;
  label: string;
  /** run_tool name; undefined for the export step. */
  tool?: string;
}

export const FLOW_STEPS: readonly FlowStep[] = [
  { id: "synthesize", label: "Synthesize", tool: "SYNTHESIZE" },
  { id: "placeRoute", label: "Place and Route", tool: "PLACEROUTE" },
  { id: "verifyTiming", label: "Verify Timing", tool: "VERIFYTIMING" },
  { id: "generateProgrammingData", label: "Generate FPGA Array Data", tool: "GENERATEPROGRAMMINGDATA" },
  { id: "generateProgrammingFile", label: "Generate Bitstream", tool: "GENERATEPROGRAMMINGFILE" },
  { id: "exportProgrammingFile", label: "Export Programming File" },
];

export const HIERARCHY_STEP = "BUILD_HIERARCHY";
export const EXPORT_STEP = "EXPORT_BITSTREAM";

export interface ExportOptions {
  /** Defaults to the project name. */
  fileName?: string;
  /** Defaults to Libero's <project>/designer/<root>/export. */
  exportDir?: string;
  /** Default STP and PPD. */
  formats?: string[];
  /**
   * Components in the trusted-facility file. Default FABRIC and SNVM: in 2026.1 the export
   * failed without -trusted_facility_file, and Libero adds an sNVM init client to PolarFire SoC designs.
   */
  components?: string[];
}

export interface BuildOptions {
  /** Run every step up to the target explicitly (one marker per step). Default true. */
  explicitUpstream?: boolean;
  export?: ExportOptions;
}

/**
 * A build job up to and including `target`. It starts with build_design_hierarchy, which
 * prints HDL errors as `Error:<msg>: <file>(<line>)` without failing (open_project does not
 * report them; a broken root then only shows as "Cannot find module named top::work").
 */
export function buildJob(
  prjxPath: string,
  projectName: string,
  target: FlowStepId,
  options: BuildOptions = {},
): JobSpec {
  const end = FLOW_STEPS.findIndex((s) => s.id === target);
  if (end < 0) {
    throw new Error(`Unknown flow step: ${target}`);
  }
  const explicit = options.explicitUpstream ?? true;
  const chosen = explicit ? FLOW_STEPS.slice(0, end + 1) : [FLOW_STEPS[end]!];
  const steps: JobStep[] = [{ name: HIERARCHY_STEP, tcl: ["build_design_hierarchy"] }];
  for (const s of chosen) {
    if (s.tool) {
      steps.push({ name: s.tool, tcl: [tclCommand("run_tool", [["name", s.tool]])] });
    } else {
      steps.push({ name: EXPORT_STEP, tcl: [exportCommand(projectName, options.export)] });
    }
  }
  // export_bitstream_file is not a run_tool step, so Libero's upstream chaining (21.3.78) is not
  // documented for it: generate the bitstream first, which chains the rest.
  if (!explicit && target === "exportProgrammingFile") {
    steps.splice(1, 0, {
      name: "GENERATEPROGRAMMINGFILE",
      tcl: ["run_tool -name {GENERATEPROGRAMMINGFILE}"],
    });
  }
  return { prjxPath, steps, saveOnFailure: true };
}

export function exportCommand(projectName: string, o: ExportOptions = {}): string {
  const args: Array<[string, string | string[]]> = [["file_name", o.fileName ?? projectName]];
  if (o.exportDir) {
    args.push(["export_dir", o.exportDir.replace(/\\/g, "/")]);
  }
  args.push(["format", (o.formats ?? ["STP", "PPD"]).join(" ")]);
  args.push(["trusted_facility_file", "1"]);
  args.push(["trusted_facility_file_components", (o.components ?? ["FABRIC", "SNVM"]).join(" ")]);
  return tclCommand("export_bitstream_file", args);
}

export function stepLabel(name: string): string {
  if (name === HIERARCHY_STEP) {
    return "Build design hierarchy";
  }
  if (name === EXPORT_STEP) {
    return "Export programming file";
  }
  return FLOW_STEPS.find((s) => s.tool === name)?.label ?? programStepLabel(name) ?? name;
}
