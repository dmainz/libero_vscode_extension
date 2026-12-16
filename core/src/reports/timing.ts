/**
 * SmartTime timing reports written by Verify Timing (Libero 2026.1): <root>_max_timing_*.xml
 * (setup) and <root>_min_timing_*.xml (hold), plus the *_violations_* flat-slack variants.
 * Layout: a design table, a "Summary" section (worst slack per clock domain and for
 * input-to-output), then per "Clock Domain <clk>" a section per path set ("SET Register to
 * Register", "SET External Setup", ...) holding a path table and "Expanded Path N" sections.
 * In the XML an expanded path's table follows its (empty) section; in the HTML it sits inside.
 */
import {
  keyValues,
  reportNumber,
  tablesOf,
  textsOf,
  type ReportDoc,
  type ReportItem,
  type ReportSection,
  type ReportTable,
} from "./reportDoc";

export type TimingAnalysis = "max" | "min";

export interface TimingClockSummary {
  name: string;
  period?: number;
  frequency?: number;
  worstSlack?: number;
  corner?: string;
}

export interface TimingStep {
  pin: string;
  type: string;
  net: string;
  cell: string;
  op: string;
  delay?: number;
  total?: number;
  fanout?: number;
  edge: string;
}

export interface TimingPath {
  /** Clock domain ("clk_a"), or "" for a flat violations list. */
  domain: string;
  /** Path set without its "SET " prefix ("Register to Register"). */
  set: string;
  index: number;
  from: string;
  to: string;
  delay?: number;
  slack?: number;
  arrival?: number;
  required?: number;
  /** Setup, hold, recovery or removal time, whichever column the set has. */
  check?: number;
  checkName?: string;
  minPeriod?: number;
  corner?: string;
  /** Every column as written, by header. */
  columns: Record<string, string>;
  /** The expanded path, when the report includes it. */
  steps?: TimingStep[];
  /** required/arrival/slack lines above the steps, by label. */
  stepSummary?: Record<string, string>;
}

export interface TimingSet {
  domain: string;
  name: string;
  paths: TimingPath[];
}

export interface TimingReport {
  title: string;
  analysis: TimingAnalysis;
  /** A flat-slack violations report rather than the per-domain timer report. */
  violations: boolean;
  /** False when Libero wrote the "This report was not generated" placeholder. */
  generated: boolean;
  date?: string;
  design: Record<string, string>;
  corners: string[];
  clocks: TimingClockSummary[];
  /** Summary rows that are not clocks ("Input to Output"). */
  other: TimingClockSummary[];
  sets: TimingSet[];
  /** Every path in report order. */
  paths: TimingPath[];
}

const CHECK_COLUMNS = [
  "Setup (ns)",
  "Hold (ns)",
  "Recovery (ns)",
  "Removal (ns)",
  "External Setup (ns)",
  "External Hold (ns)",
];

function col(table: ReportTable, name: string): number {
  return table.header.findIndex((h) => h === name);
}

function isPathTable(t: ReportTable): boolean {
  return col(t, "From") >= 0 && col(t, "To") >= 0 && col(t, "Slack (ns)") >= 0;
}

function isStepTable(t: ReportTable): boolean {
  return col(t, "Pin Name") >= 0 && col(t, "Total (ns)") >= 0;
}

function pathFromRow(t: ReportTable, row: string[], domain: string, set: string): TimingPath {
  const columns: Record<string, string> = {};
  t.header.forEach((h, i) => {
    if (h) {
      columns[h] = row[i] ?? "";
    }
  });
  const label = row[0] ?? "";
  const index = Number(/^Path (\d+)$/.exec(label)?.[1] ?? 0);
  const checkName = CHECK_COLUMNS.find((c) => c in columns);
  const p: TimingPath = {
    domain,
    set,
    index,
    from: columns["From"] ?? "",
    to: columns["To"] ?? "",
    columns,
  };
  const num = (k: string) => reportNumber(columns[k]);
  const assign = <K extends keyof TimingPath>(k: K, v: TimingPath[K] | undefined) => {
    if (v !== undefined && v !== "") {
      p[k] = v;
    }
  };
  assign("delay", num("Delay (ns)"));
  assign("slack", num("Slack (ns)"));
  assign("arrival", num("Arrival (ns)"));
  assign("required", num("Required (ns)"));
  if (checkName) {
    assign("check", num(checkName));
    p.checkName = checkName.replace(/ \(ns\)$/, "");
  }
  assign("minPeriod", num("Minimum Period (ns)"));
  assign("corner", columns["Operating Conditions"] || undefined);
  return p;
}

function stepsFromTable(t: ReportTable): { steps: TimingStep[]; summary: Record<string, string> } {
  const c = (n: string) => col(t, n);
  const [pin, type, net, cell, op, delay, total, fanout, edge] = [
    c("Pin Name"),
    c("Type"),
    c("Net Name"),
    c("Cell Name"),
    c("Op"),
    c("Delay (ns)"),
    c("Total (ns)"),
    c("Fanout"),
    c("Edge"),
  ];
  const at = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "") : "");
  const steps: TimingStep[] = [];
  const summary: Record<string, string> = {};
  let inSteps = false;
  for (const r of t.rows) {
    const first = at(r, pin);
    const rest = r.filter((_, i) => i !== pin).some((v) => v !== "");
    if (/^(From|To): /.test(first) || !rest) {
      if (/calculation$/.test(first)) {
        inSteps = /arrival/i.test(first);
      }
      continue;
    }
    if (!inSteps) {
      if (/^(data required time|data arrival time|slack)$/.test(first)) {
        summary[first] = at(r, total);
      }
      continue;
    }
    const step: TimingStep = {
      pin: first,
      type: at(r, type),
      net: at(r, net),
      cell: at(r, cell),
      op: at(r, op),
      edge: at(r, edge),
    };
    const d = reportNumber(at(r, delay));
    const tt = reportNumber(at(r, total));
    const f = reportNumber(at(r, fanout));
    if (d !== undefined) {
      step.delay = d;
    }
    if (tt !== undefined) {
      step.total = tt;
    }
    if (f !== undefined) {
      step.fanout = f;
    }
    steps.push(step);
  }
  return { steps, summary };
}

/** Walks a set section: the path table, then expanded paths in either XML or HTML layout. */
function readSet(items: ReportItem[], domain: string, setName: string, out: TimingSet[]): void {
  let current: TimingSet | undefined;
  let pendingExpand: number | undefined;
  const attach = (t: ReportTable) => {
    if (pendingExpand === undefined || !current) {
      return;
    }
    const p = current.paths.find((x) => x.index === pendingExpand);
    if (p) {
      const { steps, summary } = stepsFromTable(t);
      p.steps = steps;
      p.stepSummary = summary;
    }
    pendingExpand = undefined;
  };
  for (const it of items) {
    if (it.kind === "table") {
      if (isPathTable(it.table)) {
        current = {
          domain,
          name: setName,
          paths: it.table.rows.map((r) => pathFromRow(it.table, r, domain, setName)),
        };
        out.push(current);
      } else if (isStepTable(it.table)) {
        attach(it.table);
      }
    } else if (it.kind === "section") {
      const m = /^Expanded Path (\d+)$/.exec(it.section.name);
      if (m) {
        pendingExpand = Number(m[1]);
        const inner = tablesOf(it.section.items).find(isStepTable);
        if (inner) {
          attach(inner);
        }
      } else {
        readSection(it.section, domain, out);
      }
    }
  }
}

function setNameOf(section: string): string {
  return section.replace(/^SET /, "").replace(/^Path Set /, "");
}

function readSection(section: ReportSection, domain: string, out: TimingSet[]): void {
  const dm = /^Clock Domain (.+)$/.exec(section.name);
  if (dm) {
    for (const it of section.items) {
      if (it.kind === "section") {
        readSection(it.section, dm[1]!, out);
      }
    }
    return;
  }
  readSet(section.items, domain, setNameOf(section.name), out);
}

function summaryRows(t: ReportTable): TimingClockSummary[] {
  const i = {
    period: col(t, "Required Period (ns)"),
    freq: col(t, "Required Frequency (MHz)"),
    slack: col(t, "Worst Slack (ns)"),
    corner: col(t, "Operating Conditions"),
  };
  return t.rows.map((r) => {
    const s: TimingClockSummary = { name: r[0] ?? "" };
    const period = i.period >= 0 ? reportNumber(r[i.period]) : undefined;
    const freq = i.freq >= 0 ? reportNumber(r[i.freq]) : undefined;
    const slack = i.slack >= 0 ? reportNumber(r[i.slack]) : undefined;
    const corner = i.corner >= 0 ? r[i.corner] : undefined;
    if (period !== undefined) {
      s.period = period;
    }
    if (freq !== undefined) {
      s.frequency = freq;
    }
    if (slack !== undefined) {
      s.worstSlack = slack;
    }
    if (corner) {
      s.corner = corner;
    }
    return s;
  });
}

export function parseTimingReport(doc: ReportDoc): TimingReport {
  const title = doc.title;
  const texts = textsOf(doc.items);
  const firstTable = tablesOf(doc.items)[0];
  const design = keyValues(firstTable && firstTable.header.every((h) => !h) ? firstTable : undefined);
  const report: TimingReport = {
    title,
    analysis: /min delay/i.test(title) ? "min" : "max",
    violations: /violation/i.test(title),
    generated: !texts.some((t) => /report was not generated/i.test(t)),
    design,
    corners: (design["Multi Corner Report Operating Conditions"] ?? design["Operating Conditions"] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    clocks: [],
    other: [],
    sets: [],
    paths: [],
  };
  const date = texts.find((t) => t.startsWith("Date:"));
  if (date) {
    report.date = date.slice(5).trim();
  }
  for (const it of doc.items) {
    if (it.kind === "section" && it.section.name === "Summary") {
      for (const t of tablesOf(it.section.items)) {
        const rows = summaryRows(t);
        if (col(t, "Clock Domain") >= 0) {
          report.clocks.push(...rows);
        } else {
          report.other.push(...rows);
        }
      }
    } else if (it.kind === "section") {
      readSection(it.section, "", report.sets);
    }
  }
  // Violations reports keep their path table at the top level, after the design table.
  const topLevel = doc.items.filter((it) => it.kind !== "section");
  if (topLevel.some((it) => it.kind === "table" && isPathTable(it.table))) {
    readSet(topLevel, "", "Violations", report.sets);
  }
  report.paths = report.sets.flatMap((s) => s.paths);
  return report;
}

/** The smallest slack the report gives: from the summary, else from its paths. */
export function worstSlack(r: TimingReport): number | undefined {
  const values = [...r.clocks, ...r.other]
    .map((c) => c.worstSlack)
    .filter((v): v is number => v !== undefined);
  const fromPaths = r.paths.map((p) => p.slack).filter((v): v is number => v !== undefined);
  const all = values.length > 0 ? values : fromPaths;
  return all.length > 0 ? Math.min(...all) : undefined;
}

/** Splits a SmartTime pin name "u_cnt/q[1]:CLK" into instance path, leaf instance and pin. */
export function splitTimingPin(name: string): { path: string[]; leaf: string; pin?: string } {
  let inst = name;
  let pin: string | undefined;
  const colon = name.lastIndexOf(":");
  if (colon > 0 && !name.slice(colon).includes("]")) {
    inst = name.slice(0, colon);
    pin = name.slice(colon + 1);
  }
  const parts: string[] = [];
  let cur = "";
  let depth = 0;
  for (const ch of inst) {
    if (ch === "[") {
      depth++;
    }
    if (ch === "]") {
      depth = Math.max(0, depth - 1);
    }
    if (ch === "/" && depth === 0) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  const leaf = parts.pop() ?? "";
  return pin === undefined ? { path: parts, leaf } : { path: parts, leaf, pin };
}
