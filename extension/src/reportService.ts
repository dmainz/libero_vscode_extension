import {
  HEADLINE_RESOURCES,
  locateTimingPin,
  parseHdl,
  parseVerilogNetlist,
  readBuildSummary,
  totalWarnings,
  netlistPath,
  type BuildSummary,
  type HdlModule,
  type Loaded,
  type Netlist,
  type TimingAnalysis,
  type TimingPath,
  type TimingReport,
  type TimingStep,
  type UtilizationRow,
  type WarningCount,
} from "@libero/core";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { JobRunner } from "./jobRunner";
import type { ProjectService } from "./projectService";

const ANALYSIS_LABEL: Record<TimingAnalysis, string> = { max: "Setup (max delay)", min: "Hold (min delay)" };

export function formatNs(v: number | undefined): string {
  return v === undefined ? "n/a" : `${v.toFixed(3)} ns`;
}

const STALE_TEXT = "Out of date: older than the synthesized netlist";

/** Description prefix for a stale report, first so a narrow view does not cut it off. */
function stalePrefix(l: { stale: boolean } | undefined): string {
  return l?.stale ? "out of date · " : "";
}

function staleTooltip(l: { stale: boolean } | undefined, rerun: string): string {
  return l?.stale ? `${STALE_TEXT}. Re-run ${rerun} to refresh it.\n\n` : "";
}

/**
 * Reads the active project's build reports (designer/<root>/, synthesis/<root>.srr) and keeps
 * them current: after each job, when the project changes, and when report files change on
 * disk (a GUI build). Serves the Reports tree, the status bar and the Build Summary webview.
 */
export class ReportService implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<BuildSummary | undefined>();
  readonly onDidChange = this.emitter.event;
  private summary?: BuildSummary;
  private readonly disposables: vscode.Disposable[] = [];
  private timer?: NodeJS.Timeout;
  private netlistCache?: { file: string; mtimeMs: number; netlist: Netlist };

  constructor(
    private readonly service: ProjectService,
    jobs: JobRunner,
  ) {
    const watchers = [
      vscode.workspace.createFileSystemWatcher("**/designer/*/*.{xml,html,log}"),
      vscode.workspace.createFileSystemWatcher("**/synthesis/*.{srr,vm}"),
    ];
    for (const w of watchers) {
      this.disposables.push(
        w,
        w.onDidChange(() => this.schedule()),
        w.onDidCreate(() => this.schedule()),
        w.onDidDelete(() => this.schedule()),
      );
    }
    this.disposables.push(
      service.onDidChange(() => this.schedule()),
      jobs.onDidChangeRunning((running) => {
        if (!running) {
          this.schedule(0);
        }
      }),
    );
  }

  get current(): BuildSummary | undefined {
    return this.summary;
  }

  private schedule(ms = 500): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.update(), ms);
  }

  async update(): Promise<BuildSummary | undefined> {
    const project = this.service.state.project;
    const root = project?.activeRoot?.module;
    if (!project || !root) {
      this.summary = undefined;
    } else {
      const own = new Set(
        project.files.filter((f) => f.category === "hdl" && !f.generated).map((f) => f.path),
      );
      try {
        this.summary = await readBuildSummary(project.projectDir, root, { ownFiles: own });
      } catch {
        this.summary = undefined;
      }
    }
    this.emitter.fire(this.summary);
    return this.summary;
  }

  /** Opens the HDL line behind a SmartTime pin name ("u_cnt/q[1]:CLK"). */
  async goToPin(pin: string): Promise<boolean> {
    const project = this.service.state.project;
    const root = project?.activeRoot?.module;
    if (!project || !root) {
      return false;
    }
    const modules: HdlModule[] = [];
    for (const f of project.files.filter((x) => x.category === "hdl")) {
      try {
        modules.push(...parseHdl(await fs.readFile(f.path, "utf8"), f.path));
      } catch {
        // unreadable file: skip
      }
    }
    const loc = await locateTimingPin(pin, {
      top: root,
      modules,
      netlist: await this.netlist(project.projectDir, root),
      readFile: async (f) => fs.readFile(f, "utf8").catch(() => undefined),
    });
    if (!loc) {
      void vscode.window.showInformationMessage(`No HDL source found for ${pin}.`);
      return false;
    }
    const pos = new vscode.Position(loc.line - 1, 0);
    await vscode.window.showTextDocument(vscode.Uri.file(loc.file), {
      selection: new vscode.Range(pos, pos),
      preview: true,
    });
    if (!loc.signal) {
      void vscode.window.setStatusBarMessage(
        `Libero: ${pin} is in module ${loc.module}; its declaration was not found.`,
        5000,
      );
    }
    return true;
  }

  private async netlist(projectDir: string, root: string): Promise<Netlist | undefined> {
    const file = netlistPath(projectDir, root);
    try {
      const st = await fs.stat(file);
      if (this.netlistCache?.file !== file || this.netlistCache.mtimeMs !== st.mtimeMs) {
        this.netlistCache = {
          file,
          mtimeMs: st.mtimeMs,
          netlist: parseVerilogNetlist(await fs.readFile(file, "utf8")),
        };
      }
      return this.netlistCache.netlist;
    } catch {
      return undefined;
    }
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.emitter.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Tree

export class ReportNode extends vscode.TreeItem {
  constructor(
    label: string,
    readonly children: ReportNode[] = [],
    collapsed = vscode.TreeItemCollapsibleState.Collapsed,
  ) {
    super(label, children.length > 0 ? collapsed : vscode.TreeItemCollapsibleState.None);
  }
}

const icon = (id: string, color?: string) =>
  new vscode.ThemeIcon(id, color ? new vscode.ThemeColor(color) : undefined);
const slackIcon = (s: number | undefined) =>
  s === undefined
    ? icon("circle-outline")
    : s < 0
      ? icon("error", "testing.iconFailed")
      : icon("pass", "testing.iconPassed");

function node(
  label: string,
  opts: Partial<vscode.TreeItem> & { children?: ReportNode[]; expanded?: boolean } = {},
): ReportNode {
  const { children = [], expanded, ...rest } = opts;
  const n = new ReportNode(
    label,
    children,
    expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
  );
  Object.assign(n, rest);
  return n;
}

function reportFileProps(file: string): Partial<vscode.TreeItem> {
  return { resourceUri: vscode.Uri.file(file), contextValue: "liberoReport" };
}

function utilizationNodes(rows: UtilizationRow[]): ReportNode[] {
  const out: ReportNode[] = [];
  const children = new Map<ReportNode, ReportNode[]>();
  let parent: ReportNode | undefined;
  for (const r of rows) {
    const n = node(r.type, {
      description: `${r.used} / ${r.total} (${r.percent.toFixed(2)}%)`,
      tooltip: `${r.type}: ${r.used} of ${r.total} used`,
    });
    if (r.level > 0 && parent) {
      children.get(parent)!.push(n);
    } else {
      out.push(n);
      children.set(n, []);
      parent = n;
    }
  }
  return out.map((n) => {
    const kids = children.get(n) ?? [];
    if (kids.length === 0) {
      return n;
    }
    const withKids = node(String(n.label), {
      description: n.description,
      tooltip: n.tooltip,
      children: kids,
    });
    return withKids;
  });
}

function pinCommand(pin: string): vscode.Command {
  return { command: "libero.goToTimingPin", title: "Go to Source", arguments: [pin] };
}

function stepNodes(steps: TimingStep[]): ReportNode[] {
  return steps.map((s) =>
    node(s.pin, {
      description: [
        s.type,
        s.delay !== undefined ? `${s.op}${s.delay.toFixed(3)}` : "",
        s.total !== undefined ? `= ${s.total.toFixed(3)} ns` : "",
        s.edge,
      ]
        .filter(Boolean)
        .join("  "),
      tooltip:
        [s.net && `net ${s.net}`, s.cell && `cell ${s.cell}`, s.fanout !== undefined && `fanout ${s.fanout}`]
          .filter(Boolean)
          .join(", ") || s.pin,
      iconPath: icon(s.type === "net" ? "dash" : s.type === "cell" ? "symbol-class" : "clock"),
      command: s.type === "cell" || s.type === "net" ? pinCommand(s.pin) : undefined,
    }),
  );
}

function pathNode(p: TimingPath): ReportNode {
  const detail = [
    `From ${p.from}`,
    `To ${p.to}`,
    p.delay !== undefined && `Delay ${formatNs(p.delay)}`,
    p.arrival !== undefined && `Arrival ${formatNs(p.arrival)}`,
    p.required !== undefined && `Required ${formatNs(p.required)}`,
    p.checkName && p.check !== undefined && `${p.checkName} ${formatNs(p.check)}`,
    p.minPeriod !== undefined && `Minimum period ${formatNs(p.minPeriod)}`,
    p.corner && `Corner ${p.corner}`,
  ]
    .filter(Boolean)
    .join("\n");
  const children = [
    node(`From ${p.from}`, {
      iconPath: icon("debug-start"),
      command: pinCommand(p.from),
      tooltip: "Go to source",
    }),
    node(`To ${p.to}`, { iconPath: icon("debug-stop"), command: pinCommand(p.to), tooltip: "Go to source" }),
  ];
  if (p.steps && p.steps.length > 0) {
    children.push(node("Expanded path", { children: stepNodes(p.steps), iconPath: icon("list-tree") }));
  }
  return node(`${p.from} → ${p.to}`, {
    description: p.slack !== undefined ? `slack ${formatNs(p.slack)}` : "unconstrained",
    tooltip: detail,
    iconPath: slackIcon(p.slack),
    children,
    command: pinCommand(p.to),
  });
}

function timingNode(
  analysis: TimingAnalysis,
  t: Loaded<TimingReport>,
  worst: number | undefined,
): ReportNode {
  const r = t.report;
  const clocks = r.clocks.map((c) => {
    const sets = r.sets
      .filter((s) => s.domain === c.name && s.paths.length > 0)
      .map((s) => {
        const worstPath = Math.min(...s.paths.map((p) => p.slack ?? Infinity));
        return node(s.name, {
          description: Number.isFinite(worstPath) ? formatNs(worstPath) : `${s.paths.length} paths`,
          iconPath: slackIcon(Number.isFinite(worstPath) ? worstPath : undefined),
          children: s.paths.map(pathNode),
        });
      });
    return node(c.name, {
      description: [
        c.worstSlack !== undefined ? formatNs(c.worstSlack) : "no constraint",
        c.frequency !== undefined ? `${c.frequency} MHz` : "",
        c.corner ?? "",
      ]
        .filter(Boolean)
        .join(" · "),
      iconPath: slackIcon(c.worstSlack),
      children: sets,
    });
  });
  const other = r.other
    .filter((o) => o.worstSlack !== undefined)
    .map((o) => node(o.name, { description: formatNs(o.worstSlack), iconPath: slackIcon(o.worstSlack) }));
  const otherSets = r.sets
    .filter((s) => !r.clocks.some((c) => c.name === s.domain) && s.paths.length > 0)
    .map((s) => node(s.domain ? `${s.domain}: ${s.name}` : s.name, { children: s.paths.map(pathNode) }));
  return node(ANALYSIS_LABEL[analysis], {
    description: `${stalePrefix(t)}worst ${formatNs(worst)}`,
    tooltip: `${staleTooltip(t, "Verify Timing")}${r.title}\n${r.date ?? ""}\n${t.file}`,
    iconPath: slackIcon(worst),
    children: [...clocks, ...other, ...otherSets],
    expanded: true,
    ...reportFileProps(t.file),
  });
}

function logNode(label: string, c: WarningCount | undefined): ReportNode | undefined {
  if (!c) {
    return undefined;
  }
  const own =
    c.ownWarnings !== undefined ? `${c.ownWarnings} in your files, ${c.warnings} in all` : `${c.warnings}`;
  return node(label, {
    description: `${c.errors} errors · ${own} warnings`,
    iconPath:
      c.errors > 0
        ? icon("error", "list.errorForeground")
        : c.warnings > 0
          ? icon("warning", "list.warningForeground")
          : icon("pass"),
    command: { command: "vscode.open", title: "Open Log", arguments: [vscode.Uri.file(c.file)] },
    ...reportFileProps(c.file),
  });
}

/**
 * One expandable row at the top when any report predates the synthesized netlist, with a child
 * per stale report naming the step that rewrites it. Tree rows never wrap, so the top row stays
 * short and each detail gets its own line. The only place the warning icon is used.
 */
export function staleBanner(s: BuildSummary): ReportNode | undefined {
  const rows: { label: string; rerun: string; l: Loaded<unknown> }[] = [];
  if (s.utilization?.stale) {
    rows.push({ label: "Utilization", rerun: "Place and Route", l: s.utilization });
  }
  const setup = s.timing.max?.stale ? s.timing.max : s.violations.max?.stale ? s.violations.max : undefined;
  if (setup) {
    rows.push({ label: "Setup timing", rerun: "Verify Timing", l: setup });
  }
  const hold = s.timing.min?.stale ? s.timing.min : s.violations.min?.stale ? s.violations.min : undefined;
  if (hold) {
    rows.push({ label: "Hold timing", rerun: "Verify Timing", l: hold });
  }
  if (rows.length === 0) {
    return undefined;
  }
  const netlist = `synthesis/${s.root}.vm`;
  const children = rows.map((r) =>
    node(r.label, {
      description: `re-run ${r.rerun}`,
      tooltip: `${r.label} comes from ${path.basename(r.l.file)}, written ${new Date(r.l.mtimeMs).toLocaleString()}, before the netlist (${netlist}) was last synthesized. Re-run ${r.rerun} to refresh it.`,
      iconPath: icon("history"),
      ...reportFileProps(r.l.file),
    }),
  );
  return node("Reports out of date", {
    description: rows.length === 1 ? "1 report" : `${rows.length} reports`,
    tooltip: `These reports are older than the synthesized netlist (${netlist}), so they describe an earlier build.`,
    iconPath: icon("warning", "list.warningForeground"),
    children,
    expanded: true,
  });
}

export function buildReportTree(s: BuildSummary | undefined): ReportNode[] {
  if (!s) {
    return [];
  }
  const out: ReportNode[] = [];
  const banner = staleBanner(s);
  if (banner) {
    out.push(banner);
  }
  if (s.utilization) {
    const rows = s.utilization.report.resources;
    const head = HEADLINE_RESOURCES.map((h) => rows.find((r) => r.type === h && r.level === 0))
      .filter((r): r is UtilizationRow => r !== undefined && r.used > 0)
      .slice(0, 3)
      .map((r) => `${r.type} ${r.percent.toFixed(1)}%`)
      .join(" · ");
    out.push(
      node("Utilization", {
        description: `${stalePrefix(s.utilization)}${head}`,
        tooltip: `${staleTooltip(s.utilization, "Place and Route")}${s.utilization.report.title}\n${s.utilization.report.date ?? ""}\n${s.utilization.file}`,
        iconPath: icon("graph"),
        children: utilizationNodes(rows),
        ...reportFileProps(s.utilization.file),
      }),
    );
  }
  if (s.timing.max) {
    out.push(timingNode("max", s.timing.max, s.setupSlack));
  }
  if (s.timing.min) {
    out.push(timingNode("min", s.timing.min, s.holdSlack));
  }
  for (const a of ["max", "min"] as const) {
    const v = s.violations[a];
    if (v && v.report.paths.length > 0) {
      out.push(
        node(`${a === "max" ? "Setup" : "Hold"} violations`, {
          description: `${stalePrefix(v)}${v.report.paths.length} paths`,
          tooltip: `${staleTooltip(v, "Verify Timing")}${v.file}`,
          iconPath: icon("error", "testing.iconFailed"),
          children: v.report.paths.map(pathNode),
          ...reportFileProps(v.file),
        }),
      );
    }
  }
  const logs = [
    logNode("Synthesis", s.logs.synthesis),
    logNode("Compile", s.logs.compile),
    logNode("Place and Route", s.logs.layout),
  ].filter((n): n is ReportNode => n !== undefined);
  if (logs.length > 0) {
    out.push(
      node("Messages", {
        description: `${totalWarnings(s)} warnings`,
        children: logs,
        iconPath: icon("output"),
      }),
    );
  }
  return out;
}

export class ReportTreeProvider implements vscode.TreeDataProvider<ReportNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<ReportNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private roots: ReportNode[] = [];
  private readonly sub: vscode.Disposable;

  constructor(reports: ReportService) {
    this.roots = buildReportTree(reports.current);
    this.sub = reports.onDidChange((s) => {
      this.roots = buildReportTree(s);
      void vscode.commands.executeCommand("setContext", "libero.hasReports", this.roots.length > 0);
      this.emitter.fire(undefined);
    });
  }

  getTreeItem(n: ReportNode): vscode.TreeItem {
    return n;
  }

  getChildren(n?: ReportNode): ReportNode[] {
    return n ? n.children : this.roots;
  }

  dispose(): void {
    this.sub.dispose();
    this.emitter.dispose();
  }
}

// ---------------------------------------------------------------------------------------------
// Status bar

export class ReportStatus implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(
    "libero.reports",
    vscode.StatusBarAlignment.Left,
    49,
  );
  private readonly sub: vscode.Disposable;

  constructor(reports: ReportService) {
    this.item.name = "Libero Build Summary";
    this.item.command = "libero.showBuildSummary";
    this.sub = reports.onDidChange((s) => this.render(s));
    this.render(reports.current);
  }

  private render(s: BuildSummary | undefined): void {
    const text = statusText(s);
    if (!text) {
      this.item.hide();
      return;
    }
    this.item.text = text;
    this.item.tooltip = "Libero build summary: worst setup slack and fabric utilization. Click for details.";
    const failing = (s?.setupSlack ?? 0) < 0 || (s?.holdSlack ?? 0) < 0;
    this.item.backgroundColor = failing ? new vscode.ThemeColor("statusBarItem.errorBackground") : undefined;
    this.item.show();
  }

  dispose(): void {
    this.sub.dispose();
    this.item.dispose();
  }
}

export function statusText(s: BuildSummary | undefined): string | undefined {
  if (!s || (!s.utilization && !s.timing.max && !s.timing.min)) {
    return undefined;
  }
  const parts: string[] = [];
  if (s.timing.max || s.timing.min) {
    const worst = [s.setupSlack, s.holdSlack].filter((v): v is number => v !== undefined);
    const w = worst.length > 0 ? Math.min(...worst) : undefined;
    parts.push(
      `${w !== undefined && w < 0 ? "$(error)" : "$(watch)"} ${w !== undefined ? `${w.toFixed(3)} ns` : "no timing"}`,
    );
  }
  const lut = s.utilization?.report.resources.find((r) => r.type === "4LUT");
  if (lut) {
    parts.push(`LUT ${lut.percent.toFixed(1)}%`);
  }
  const stale = [s.utilization, s.timing.max, s.timing.min].some((l) => l?.stale);
  return parts.join(" · ") + (stale ? " $(history)" : "");
}

// ---------------------------------------------------------------------------------------------
// Build Summary webview

function esc(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

function openLink(file: string, label: string): string {
  const args = encodeURIComponent(JSON.stringify([vscode.Uri.file(file)]));
  return `<a href="command:vscode.open?${args}">${esc(label)}</a>`;
}

function pinLink(pin: string): string {
  const args = encodeURIComponent(JSON.stringify([pin]));
  return `<a href="command:libero.goToTimingPin?${args}" title="Go to source"><code>${esc(pin)}</code></a>`;
}

function slackCell(v: number | undefined): string {
  const cls = v === undefined ? "na" : v < 0 ? "bad" : "good";
  return `<span class="${cls}">${esc(formatNs(v))}</span>`;
}

export function summaryHtml(s: BuildSummary | undefined, cspSource: string): string {
  const head = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline';">
<style>
body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 0 1em 2em; }
h1 { font-size: 1.4em; } h2 { font-size: 1.1em; margin-top: 1.6em; border-bottom: 1px solid var(--vscode-panel-border); }
table { border-collapse: collapse; } td, th { padding: 2px 10px 2px 0; text-align: left; vertical-align: top; }
td.num { text-align: right; font-variant-numeric: tabular-nums; }
.tiles { display: flex; gap: 1em; flex-wrap: wrap; }
.tile { border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: .6em 1em; min-width: 9em; }
.tile .v { font-size: 1.5em; font-weight: 600; } .tile .k { opacity: .8; }
.bad { color: var(--vscode-testing-iconFailed, #f14c4c); } .good { color: var(--vscode-testing-iconPassed, #73c991); } .na { opacity: .7; }
.bar { background: var(--vscode-editorWidget-background); width: 12em; height: .7em; display: inline-block; }
.bar > span { background: var(--vscode-progressBar-background); height: 100%; display: block; }
.sub td:first-child { padding-left: 1.2em; opacity: .85; }
.stale { color: var(--vscode-editorWarning-foreground); }
a { color: var(--vscode-textLink-foreground); }
</style></head><body>`;
  if (!s || (!s.utilization && !s.timing.max && !s.timing.min && !s.logs.synthesis)) {
    return `${head}<h1>Libero Build Summary</h1><p>No build reports yet. Run a build (Synthesize, Place and Route, Verify Timing) and they appear here.</p></body></html>`;
  }
  const parts: string[] = [head, `<h1>Libero Build Summary — ${esc(s.root)}</h1>`];
  const lut = s.utilization?.report.resources.find((r) => r.type === "4LUT");
  const dff = s.utilization?.report.resources.find((r) => r.type === "DFF");
  const tile = (k: string, v: string) =>
    `<div class="tile"><div class="v">${v}</div><div class="k">${esc(k)}</div></div>`;
  parts.push(
    `<div class="tiles">`,
    tile("Worst setup slack", s.timing.max ? slackCell(s.setupSlack) : `<span class="na">not run</span>`),
    tile("Worst hold slack", s.timing.min ? slackCell(s.holdSlack) : `<span class="na">not run</span>`),
    lut ? tile("4LUT", `${lut.percent.toFixed(2)}%`) : "",
    dff ? tile("DFF", `${dff.percent.toFixed(2)}%`) : "",
    tile("Warnings", String(totalWarnings(s))),
    `</div>`,
  );
  const stale = (l: { stale: boolean } | undefined, what: string) =>
    l?.stale
      ? `<p class="stale">This ${what} report is older than the synthesized netlist; re-run the build to refresh it.</p>`
      : "";

  for (const a of ["max", "min"] as const) {
    const t = s.timing[a];
    if (!t) {
      continue;
    }
    const r = t.report;
    parts.push(`<h2>${esc(ANALYSIS_LABEL[a])}</h2>`, stale(t, "timing"));
    parts.push(
      `<p>${openLink(t.file, path.basename(t.file))}${r.date ? ` · ${esc(r.date)}` : ""}${r.design["Design State"] ? ` · ${esc(r.design["Design State"])}` : ""}</p>`,
    );
    parts.push(
      `<table><tr><th>Clock domain</th><th>Period</th><th>Frequency</th><th>Worst slack</th><th>Corner</th></tr>`,
    );
    for (const c of [...r.clocks, ...r.other.filter((o) => o.worstSlack !== undefined)]) {
      parts.push(
        `<tr><td>${esc(c.name)}</td><td class="num">${c.period !== undefined ? esc(formatNs(c.period)) : ""}</td><td class="num">${c.frequency !== undefined ? `${c.frequency} MHz` : ""}</td><td class="num">${slackCell(c.worstSlack)}</td><td>${esc(c.corner ?? "")}</td></tr>`,
      );
    }
    parts.push(`</table>`);
    const worst = [...r.paths]
      .filter((p) => p.slack !== undefined)
      .sort((x, y) => x.slack! - y.slack!)
      .slice(0, 5);
    if (worst.length > 0) {
      parts.push(
        `<p>Worst paths:</p><table><tr><th>Slack</th><th>From</th><th>To</th><th>Clock</th><th>Set</th></tr>`,
      );
      for (const p of worst) {
        parts.push(
          `<tr><td class="num">${slackCell(p.slack)}</td><td>${pinLink(p.from)}</td><td>${pinLink(p.to)}</td><td>${esc(p.domain)}</td><td>${esc(p.set)}</td></tr>`,
        );
      }
      parts.push(`</table>`);
    }
  }

  if (s.utilization) {
    const u = s.utilization;
    parts.push(`<h2>Utilization</h2>`, stale(u, "resource"));
    parts.push(
      `<p>${openLink(u.file, path.basename(u.file))}${u.report.date ? ` · ${esc(u.report.date)}` : ""}</p><table>`,
    );
    parts.push(`<tr><th>Resource</th><th>Used</th><th>Total</th><th></th><th>%</th></tr>`);
    for (const r of u.report.resources) {
      const pct = Math.max(0, Math.min(100, r.percent));
      parts.push(
        `<tr${r.level > 0 ? ` class="sub"` : ""}><td>${esc(r.type)}</td><td class="num">${r.used}</td><td class="num">${r.total}</td><td><span class="bar"><span style="width:${pct}%"></span></span></td><td class="num">${r.percent.toFixed(2)}</td></tr>`,
      );
    }
    parts.push(`</table>`);
  }

  const logs: [string, WarningCount | undefined][] = [
    ["Synthesis", s.logs.synthesis],
    ["Compile", s.logs.compile],
    ["Place and Route", s.logs.layout],
  ];
  if (logs.some(([, c]) => c)) {
    parts.push(`<h2>Messages</h2><table><tr><th>Step</th><th>Errors</th><th>Warnings</th><th>Log</th></tr>`);
    for (const [label, c] of logs) {
      if (!c) {
        continue;
      }
      const w =
        c.ownWarnings !== undefined
          ? `${c.ownWarnings} in your files (${c.warnings} in all)`
          : String(c.warnings);
      parts.push(
        `<tr><td>${esc(label)}</td><td class="num">${c.errors}</td><td>${esc(w)}</td><td>${openLink(c.file, path.basename(c.file))}</td></tr>`,
      );
    }
    parts.push(`</table>`);
  }
  parts.push(`</body></html>`);
  return parts.join("\n");
}

export class BuildSummaryPanel implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private readonly sub: vscode.Disposable;

  constructor(private readonly reports: ReportService) {
    this.sub = reports.onDidChange((s) => {
      if (this.panel) {
        this.panel.webview.html = summaryHtml(s, this.panel.webview.cspSource);
      }
    });
  }

  async show(): Promise<void> {
    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel(
        "libero.buildSummary",
        "Libero Build Summary",
        vscode.ViewColumn.Active,
        {
          enableCommandUris: ["vscode.open", "libero.goToTimingPin"],
          enableScripts: false,
        },
      );
      this.panel.onDidDispose(() => (this.panel = undefined));
    } else {
      this.panel.reveal();
    }
    const s = (await this.reports.update()) ?? this.reports.current;
    this.panel.webview.html = summaryHtml(s, this.panel.webview.cspSource);
  }

  /** Exposed for tests. */
  get html(): string | undefined {
    return this.panel?.webview.html;
  }

  dispose(): void {
    this.sub.dispose();
    this.panel?.dispose();
  }
}
