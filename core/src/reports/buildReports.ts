/**
 * Finds a project's latest build reports and reduces them to a summary: utilization, worst
 * setup and hold slack, and warning counts. Files (Libero 2026.1, designer/<root>/):
 * <root>_compile_netlist_resources, <root>_{max,min}_timing[_violations]_<corner>, each as .xml
 * (batch) or .html (GUI), plus the tool logs <root>_compile_netlist.log and
 * <root>_layout_log.log, and Synplify's synthesis/<root>.srr.
 */
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { parseSynplifyMessages } from "../libero/log";
import { parseReport } from "./reportDoc";
import { parseTimingReport, worstSlack, type TimingAnalysis, type TimingReport } from "./timing";
import { parseUtilizationReport, type UtilizationReport } from "./utilization";

export const TIMING_CORNERS = ["multi_corner", "slow_lv_ht", "slow_lv_lt", "fast_hv_lt"] as const;

export interface ReportFile {
  file: string;
  mtimeMs: number;
}

export interface Loaded<T> extends ReportFile {
  report: T;
  /** Older than the netlist (or, for timing, the compile report): a later build step has not rerun. */
  stale: boolean;
}

export interface WarningCount {
  errors: number;
  warnings: number;
  /** Warnings in the user's own files (Synplify only); undefined when not known. */
  ownWarnings?: number;
  file: string;
}

export interface BuildSummary {
  root: string;
  designerDir: string;
  utilization?: Loaded<UtilizationReport>;
  timing: Partial<Record<TimingAnalysis, Loaded<TimingReport>>>;
  violations: Partial<Record<TimingAnalysis, Loaded<TimingReport>>>;
  /** Worst setup (max) and hold (min) slack. */
  setupSlack?: number;
  holdSlack?: number;
  logs: { synthesis?: WarningCount; compile?: WarningCount; layout?: WarningCount };
  /** synthesis/<root>.vm, when present. */
  netlist?: ReportFile;
}

async function stat(file: string): Promise<ReportFile | undefined> {
  try {
    const s = await fs.stat(file);
    return s.isFile() ? { file, mtimeMs: s.mtimeMs } : undefined;
  } catch {
    return undefined;
  }
}

/** The newer of <base>.xml and <base>.html. */
export async function latestReport(base: string): Promise<ReportFile | undefined> {
  const found = (await Promise.all([stat(`${base}.xml`), stat(`${base}.html`)])).filter(
    (f): f is ReportFile => f !== undefined,
  );
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
}

export function designerDir(projectDir: string, root: string): string {
  return path.join(projectDir, "designer", root);
}

/** Report base paths (without extension) for one analysis, multi-corner first. */
export function timingReportBases(
  projectDir: string,
  root: string,
  analysis: TimingAnalysis,
  violations: boolean,
): string[] {
  const dir = designerDir(projectDir, root);
  return TIMING_CORNERS.map((c) =>
    path.join(dir, `${root}_${analysis}_timing${violations ? "_violations" : ""}_${c}`),
  );
}

async function loadTiming(
  bases: string[],
  newerThan: number | undefined,
): Promise<Loaded<TimingReport> | undefined> {
  for (const base of bases) {
    const f = await latestReport(base);
    if (!f) {
      continue;
    }
    const report = parseTimingReport(parseReport(await fs.readFile(f.file, "utf8")));
    if (!report.generated) {
      continue;
    }
    return { ...f, report, stale: newerThan !== undefined && f.mtimeMs < newerThan };
  }
  return undefined;
}

const LIBERO_LOG_RE = /^\s*(Error|Warning)\s*:/i;

/** Counts "Error:" and "Warning:" lines in a Libero tool log. */
export function countLogMessages(text: string): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const line of text.split(/\r?\n/)) {
    const m = LIBERO_LOG_RE.exec(line);
    if (m) {
      if (m[1]!.toLowerCase() === "error") {
        errors++;
      } else {
        warnings++;
      }
    }
  }
  return { errors, warnings };
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

export interface SummaryOptions {
  /** The user's own source files, to count Synplify warnings in them. */
  ownFiles?: ReadonlySet<string>;
}

export async function readBuildSummary(
  projectDir: string,
  root: string,
  options: SummaryOptions = {},
): Promise<BuildSummary> {
  const dir = designerDir(projectDir, root);
  const netlist = await stat(path.join(projectDir, "synthesis", `${root}.vm`));
  const summary: BuildSummary = { root, designerDir: dir, timing: {}, violations: {}, logs: {} };
  if (netlist) {
    summary.netlist = netlist;
  }

  const util = await latestReport(path.join(dir, `${root}_compile_netlist_resources`));
  if (util) {
    summary.utilization = {
      ...util,
      report: parseUtilizationReport(parseReport(await fs.readFile(util.file, "utf8"))),
      stale: netlist !== undefined && util.mtimeMs < netlist.mtimeMs,
    };
  }
  const newest = Math.max(netlist?.mtimeMs ?? 0, util?.mtimeMs ?? 0) || undefined;
  for (const analysis of ["max", "min"] as const) {
    const t = await loadTiming(timingReportBases(projectDir, root, analysis, false), newest);
    if (t) {
      summary.timing[analysis] = t;
    }
    const v = await loadTiming(timingReportBases(projectDir, root, analysis, true), newest);
    if (v) {
      summary.violations[analysis] = v;
    }
  }
  if (summary.timing.max) {
    const s = worstSlack(summary.timing.max.report);
    if (s !== undefined) {
      summary.setupSlack = s;
    }
  }
  if (summary.timing.min) {
    const s = worstSlack(summary.timing.min.report);
    if (s !== undefined) {
      summary.holdSlack = s;
    }
  }

  const srrFile = path.join(projectDir, "synthesis", `${root}.srr`);
  const srr = await readText(srrFile);
  if (srr !== undefined) {
    const all = parseSynplifyMessages(srr);
    const count: WarningCount = {
      file: srrFile,
      errors: all.filter((m) => m.severity === "error").length,
      warnings: all.filter((m) => m.severity === "warning").length,
    };
    if (options.ownFiles) {
      count.ownWarnings = all.filter(
        (m) => m.severity === "warning" && m.file && options.ownFiles!.has(m.file),
      ).length;
    }
    summary.logs.synthesis = count;
  }
  for (const [key, name] of [
    ["compile", `${root}_compile_netlist.log`],
    ["layout", `${root}_layout_log.log`],
  ] as const) {
    const file = path.join(dir, name);
    const text = await readText(file);
    if (text !== undefined) {
      summary.logs[key] = { file, ...countLogMessages(text) };
    }
  }
  return summary;
}

/** Total warnings across the logs (own-file Synplify warnings when known). */
export function totalWarnings(s: BuildSummary): number {
  const syn = s.logs.synthesis;
  return (
    (syn ? (syn.ownWarnings ?? syn.warnings) : 0) +
    (s.logs.compile?.warnings ?? 0) +
    (s.logs.layout?.warnings ?? 0)
  );
}
