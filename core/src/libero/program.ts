import { promises as fs } from "node:fs";
import * as path from "node:path";
import type { LiberoProject } from "../project/model";
import { MARKER, stepCall, stepProc, type JobSpec } from "./job";
import type { RunResult } from "./runner";
import { tclCommand, tclWord } from "./tcl";

/**
 * Device programming (plan, M2): Libero exports a FlashPro Express job (.job), then
 * FlashPro Express runs it in batch mode (`FPExpress SCRIPT:<file>`).
 *
 * Observed with 2026.1.0.17 on project0 (MPFS250T), no programmer connected
 * (docs/spikes/M2-programming.md):
 *  - `export_prog_job` fails without a reason when programming data is not up to date.
 *  - `create_job_project` builds a chain-mode project: `set_programming_action` needs
 *    `-name <device>`. The device name (MPFS250T) is not the .prjx die (PA5SOC250T).
 *  - No programmer: `get_connected_programmers` fails with "No connected programmers";
 *    `run_selected_actions` fails with "No programmers found. ...".
 *  - An uncaught error ends FlashPro Express with exit code 1, as Libero does.
 *  - FlashPro Express ran without LM_LICENSE_FILE.
 *  - `create_job_project` fails when -job_project_location does not exist yet.
 *  - Messages that would be dialogs end in "[OK]".
 */

/** Actions offered to the user. All three are in FlashPro Express's list for MPFS250T. */
export const PROGRAM_ACTIONS = ["PROGRAM", "VERIFY", "ERASE"] as const;
export type ProgramAction = (typeof PROGRAM_ACTIONS)[number];

export const EXPORT_JOB_STEP = "export-prog-job";
export const PROGRAM_STEPS = {
  createJob: "create-job",
  findProgrammer: "find-programmer",
  setAction: "set-action",
  runAction: "run-action",
} as const;

export interface ExportJobOptions {
  /** Default: Libero's own default, designer/<root>/export. */
  exportDir?: string;
  /** Default FABRIC SNVM (same as the programming-file export). */
  components?: string[];
}

/** Folder Libero exports programming files and jobs to by default. */
export function exportDirOf(project: LiberoProject): string | undefined {
  const root = project.activeRoot?.module;
  return root ? path.join(project.projectDir, "designer", root, "export") : undefined;
}

/** Libero job: export a FlashPro Express job. Needs up-to-date programming data. */
export function exportJobSpec(project: LiberoProject, o: ExportJobOptions = {}): JobSpec {
  const dir = o.exportDir ?? exportDirOf(project);
  if (!dir) {
    throw new Error("The project has no root module. Set one and build before exporting a programming job.");
  }
  const cmd = tclCommand("export_prog_job", [
    ["job_file_name", project.name],
    ["export_dir", dir.replace(/\\/g, "/")],
    ["bitstream_file_type", "TRUSTED_FACILITY"],
    ["bitstream_file_components", (o.components ?? ["FABRIC", "SNVM"]).join(" ")],
    ["design_bitstream_format", "PPD"],
  ]);
  return { prjxPath: project.prjxPath, steps: [{ name: EXPORT_JOB_STEP, tcl: [cmd] }] };
}

export interface ProgrammingJobFile {
  path: string;
  mtime: Date;
}

/** FlashPro Express jobs in designer/<any>/export, newest first. */
export async function findProgrammingJobs(projectDir: string): Promise<ProgrammingJobFile[]> {
  const designer = path.join(projectDir, "designer");
  let roots: string[];
  try {
    roots = await fs.readdir(designer);
  } catch {
    return [];
  }
  const found: ProgrammingJobFile[] = [];
  for (const r of roots) {
    const dir = path.join(designer, r, "export");
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      if (n.toLowerCase().endsWith(".job")) {
        const p = path.join(dir, n);
        const st = await fs.stat(p);
        if (st.isFile()) {
          found.push({ path: p, mtime: st.mtime });
        }
      }
    }
  }
  return found.sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
}

export interface ProgramSpec {
  /** Libero-exported .job file. */
  jobFile: string;
  /** Folder for the FlashPro Express project. Must exist: create_job_project fails otherwise (2026.1). */
  workDir: string;
  /** Fallback device name when the .pro cannot be read; FlashPro Express's own name wins. */
  device: string;
  action: ProgramAction;
  /** Programmer id; empty = the only connected programmer. */
  programmer?: string;
}

/** FlashPro Express Tcl for one programming run. */
export function generateProgramScript(spec: ProgramSpec): string {
  const slash = (p: string) => p.replace(/\\/g, "/");
  const action = tclWord(spec.action);
  const device = tclWord(spec.device);
  // create_job_project makes <location>/<job name>/<job name>.pro (2026.1).
  const jobName = path.basename(spec.jobFile).replace(/\.job$/i, "");
  const proFile = `${slash(spec.workDir)}/${jobName}/${jobName}.pro`;
  const steps = [
    {
      name: PROGRAM_STEPS.createJob,
      tcl: [
        tclCommand("create_job_project", [
          ["job_project_location", slash(spec.workDir)],
          ["job_file", slash(spec.jobFile)],
          ["overwrite", "1"],
        ]),
      ],
    },
    {
      name: PROGRAM_STEPS.findProgrammer,
      tcl: [
        "set ::liberoext_prgs [get_connected_programmers]",
        `puts "${MARKER} programmers $::liberoext_prgs"`,
        ...(spec.programmer
          ? []
          : [
              "if {[llength $::liberoext_prgs] > 1} {",
              `  puts "${MARKER} many-programmers"`,
              '  error "several programmers"',
              "}",
            ]),
      ],
    },
    {
      // Chain mode needs -name with FlashPro Express's device name, which can differ from
      // the die in the .prjx (project0: PA5SOC250T in Libero, MPFS250T in the .pro), so it
      // is read from the created .pro. Single-device mode refuses -name (docs): fall back.
      name: PROGRAM_STEPS.setAction,
      tcl: [
        `set ::liberoext_dev ${device}`,
        `if {![catch {open ${tclWord(proFile)}} ::liberoext_f]} {`,
        "  set ::liberoext_x [read $::liberoext_f]",
        "  close $::liberoext_f",
        String.raw`  regexp {<Device type="ACTEL">\s*<Name>\s*([^<\s]+)} $::liberoext_x -> ::liberoext_dev`,
        "}",
        `puts "${MARKER} device $::liberoext_dev"`,
        `if {[catch {set_programming_action -name $::liberoext_dev -action ${action}}]} {`,
        `  set_programming_action -action ${action}`,
        "}",
      ],
    },
    {
      name: PROGRAM_STEPS.runAction,
      tcl: [
        spec.programmer
          ? tclCommand("run_selected_actions", [["name", spec.programmer]])
          : "run_selected_actions",
      ],
    },
  ];
  const lines = [
    "# Generated by the Libero VS Code extension. Changes here are not kept.",
    ...stepProc(["catch {close_project}"]),
    `puts "${MARKER} job-begin"`,
  ];
  for (const s of steps) {
    lines.push(...stepCall(s));
  }
  lines.push("close_project", `puts "${MARKER} job-done"`, "");
  return lines.join("\n");
}

export type ProgramOutcome = "passed" | "failed" | "no-programmer" | "many-programmers" | "cancelled";

export interface ProgramResult {
  outcome: ProgramOutcome;
  /** Programmers FlashPro Express reported, as "<id> <type>". */
  programmers: string[];
  message: string;
}

export function programResult(r: RunResult, spec: Pick<ProgramSpec, "action">): ProgramResult {
  const programmers = parseProgrammers(r.log);
  const failed = r.parsed.steps.find((s) => s.status === "failed")?.name;
  const firstError = r.parsed.messages.find((m) => m.severity === "error")?.message;
  if (r.cancelled) {
    return { outcome: "cancelled", programmers, message: `${spec.action} cancelled.` };
  }
  if (r.success) {
    return { outcome: "passed", programmers, message: `${spec.action} passed.` };
  }
  if (new RegExp(`^${MARKER} many-programmers`, "m").test(r.log)) {
    return {
      outcome: "many-programmers",
      programmers,
      message: "Several programmers are connected. Set libero.program.programmer to the one to use.",
    };
  }
  if (
    failed === PROGRAM_STEPS.findProgrammer ||
    r.parsed.messages.some((m) => /No (connected )?programmers/i.test(m.message))
  ) {
    return {
      outcome: "no-programmer",
      programmers,
      message: "No programmer found. Connect a FlashPro programmer and check its driver.",
    };
  }
  return {
    outcome: "failed",
    programmers,
    message: `${spec.action} failed${firstError ? `: ${firstError}` : "."}`,
  };
}

/** "@@LIBEROEXT programmers {1380217 FP6} {S200XTYQWQ FP5}" → ["1380217 FP6", "S200XTYQWQ FP5"]. */
export function parseProgrammers(log: string): string[] {
  const m = new RegExp(`^${MARKER} programmers (.*)$`, "m").exec(log);
  if (!m) {
    return [];
  }
  const out: string[] = [];
  for (const g of m[1]!.matchAll(/\{([^}]*)\}|(\S+)/g)) {
    out.push((g[1] ?? g[2]!).trim());
  }
  return out;
}

export function programStepLabel(name: string): string | undefined {
  return {
    [EXPORT_JOB_STEP]: "Export programming job",
    [PROGRAM_STEPS.createJob]: "Load programming job",
    [PROGRAM_STEPS.findProgrammer]: "Find programmer",
    [PROGRAM_STEPS.setAction]: "Select action",
    [PROGRAM_STEPS.runAction]: "Run action",
  }[name];
}
