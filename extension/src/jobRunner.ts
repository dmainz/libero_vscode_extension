import {
  checkJob,
  dedupeMessages,
  generateJobScript,
  parseSynplifyMessages,
  programResult,
  generateProgramScript,
  runJob,
  scanSessions,
  stepLabel,
  type JobSpec,
  type LogMessage,
  type ProgramResult,
  type ProgramSpec,
  type RunResult,
} from "@libero/core";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { ProjectService } from "./projectService";

export interface JobRequest {
  /** Shown in progress, status bar and log. */
  title: string;
  spec: JobSpec;
  /** Replace Problems-panel entries from earlier jobs. Default true. */
  replaceDiagnostics?: boolean;
  /** Extra output sink (e.g. a task terminal). */
  onOutput?: (text: string) => void;
  /** External cancellation (e.g. a task being terminated). */
  signal?: AbortSignal;
  /** Added to the error message when the job fails. */
  hint?: string;
}

export type JobOutcome = { ran: false; reason: string } | { ran: true; result: RunResult };

export interface ProgramRequest {
  title: string;
  /** The work folder is created and removed by the runner. */
  spec: Omit<ProgramSpec, "workDir">;
}

export type ProgramOutcome =
  { ran: false; reason: string } | { ran: true; result: RunResult; program: ProgramResult };

type Status =
  | { kind: "idle" }
  | { kind: "running"; title: string; step?: string }
  | { kind: "done"; title: string; result: RunResult };

/**
 * Runs Libero jobs one at a time and reports them: output channel, progress with cancel,
 * status bar, Problems panel. Refuses while Libero has the project open; asks before a
 * job converts a project saved by an older Libero.
 */
export class JobRunner implements vscode.Disposable {
  private readonly output = vscode.window.createOutputChannel("Libero Jobs");
  private readonly diagnostics = vscode.languages.createDiagnosticCollection("libero");
  private readonly statusItem = vscode.window.createStatusBarItem(
    "libero.status",
    vscode.StatusBarAlignment.Left,
    50,
  );
  private current?: AbortController;
  private status: Status = { kind: "idle" };
  private readonly changed = new vscode.EventEmitter<boolean>();
  /** Fires with `true` when a job starts and `false` when it ends. */
  readonly onDidChangeRunning = this.changed.event;

  constructor(private readonly service: ProjectService) {
    this.statusItem.name = "Libero";
    this.render();
    this.statusItem.show();
  }

  get running(): boolean {
    return this.current !== undefined;
  }

  cancel(): void {
    this.current?.abort();
  }

  showLog(): void {
    this.output.show(true);
  }

  async run(req: JobRequest): Promise<JobOutcome> {
    if (this.current) {
      void vscode.window.showWarningMessage(
        "A Libero job is already running. Cancel it or wait for it to finish.",
      );
      return { ran: false, reason: "busy" };
    }
    const { project, install } = this.service.state;
    if (!project) {
      return { ran: false, reason: "no-project" };
    }
    const sessions = await scanSessions(project.projectDir, project.prjxPath);
    if (sessions.stale.length > 0) {
      this.output.appendLine(
        `[info] Leftover Libero session markers (not in use): ${sessions.stale.join(", ")}`,
      );
    }
    const check = checkJob(project, install, sessions);
    if (check.verdict === "blocked") {
      const action = check.reason === "no-install" ? "Open Settings" : undefined;
      void vscode.window.showErrorMessage(check.message, ...(action ? [action] : [])).then((c) => {
        if (c) {
          void vscode.commands.executeCommand("workbench.action.openSettings", "libero.installPath");
        }
      });
      return { ran: false, reason: check.reason };
    }
    let spec = req.spec;
    if (check.verdict === "confirm-convert") {
      const backupFile = `${project.projectDir}_backup_${timestamp()}.zip`;
      const choice = await vscode.window.showWarningMessage(
        check.message,
        { modal: true, detail: `Backup: ${backupFile}` },
        "Convert and Run",
      );
      if (choice !== "Convert and Run") {
        return { ran: false, reason: "convert-declined" };
      }
      spec = { ...spec, convert: { backupFile } };
    }

    try {
      const result = await this.execute(req.title, generateJobScript(spec), "libero", req);
      await this.publishDiagnostics(result, req.replaceDiagnostics ?? true);
      this.report(req.title, result, req.hint);
      this.setStatus({ kind: "done", title: req.title, result });
      return { ran: true, result };
    } catch (e) {
      this.startFailed("Libero", e);
      return { ran: false, reason: "spawn-failed" };
    } finally {
      await this.service.reload();
    }
  }

  /**
   * Runs FlashPro Express on an exported programming job. Does not touch the Libero
   * project, so it is allowed while the Libero GUI has the project open.
   */
  async program(req: ProgramRequest): Promise<ProgramOutcome> {
    if (this.current) {
      void vscode.window.showWarningMessage(
        "A Libero job is already running. Cancel it or wait for it to finish.",
      );
      return { ran: false, reason: "busy" };
    }
    const { install } = this.service.state;
    if (!install?.fpExpress) {
      void vscode.window.showErrorMessage(
        install
          ? `FlashPro Express was not found in ${install.root}.`
          : "No Libero install found. Set libero.installPath.",
      );
      return { ran: false, reason: "no-fpexpress" };
    }
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "libero-fpexpress-"));
    const spec: ProgramSpec = { ...req.spec, workDir };
    try {
      const result = await this.execute(req.title, generateProgramScript(spec), "fpexpress", {});
      const program = programResult(result, spec);
      this.reportProgram(req.title, result, program);
      this.setStatus({ kind: "done", title: req.title, result });
      return { ran: true, result, program };
    } catch (e) {
      this.startFailed("FlashPro Express", e);
      return { ran: false, reason: "spawn-failed" };
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  }

  /**
   * Runs a script that does not touch the user's project (e.g. the device-database harvest
   * in a throwaway project): no session check, no reload afterwards. Errors are reported by
   * the caller; the job log has the details.
   */
  async runScript(req: {
    title: string;
    script: string;
    tool?: "libero" | "fpexpress";
  }): Promise<JobOutcome> {
    if (this.current) {
      return { ran: false, reason: "busy" };
    }
    if (!this.service.state.install) {
      return { ran: false, reason: "no-install" };
    }
    try {
      const result = await this.execute(req.title, req.script, req.tool ?? "libero", {});
      this.setStatus({ kind: "done", title: req.title, result });
      return { ran: true, result };
    } catch (e) {
      this.startFailed(req.tool === "fpexpress" ? "FlashPro Express" : "Libero", e);
      return { ran: false, reason: "spawn-failed" };
    }
  }

  /** One tracked run: output channel, progress with cancel, status bar. */
  private async execute(
    title: string,
    script: string,
    tool: "libero" | "fpexpress",
    req: Pick<JobRequest, "onOutput" | "signal">,
  ): Promise<RunResult> {
    const { project, install } = this.service.state;
    const ac = new AbortController();
    req.signal?.addEventListener("abort", () => ac.abort(), { once: true });
    this.current = ac;
    this.changed.fire(true);
    this.setStatus({ kind: "running", title });
    const config = vscode.workspace.getConfiguration("libero");
    const licenseFile = config.get<string>("licenseFile") || undefined;
    this.output.appendLine("");
    this.output.appendLine(`===== ${title} — ${project?.name ?? ""} — ${new Date().toLocaleString()} =====`);
    try {
      return await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Libero: ${title}`, cancellable: true },
        (progress, token) => {
          token.onCancellationRequested(() => ac.abort());
          let pending = "";
          return runJob({
            install: install!,
            tool,
            script,
            licenseFile,
            signal: ac.signal,
            onOutput: (text) => {
              this.output.append(text);
              req.onOutput?.(text);
              pending += text;
              const lines = pending.split("\n");
              pending = lines.pop() ?? "";
              for (const line of lines) {
                const m = /^@@LIBEROEXT step-begin (\S+)/.exec(line);
                if (m) {
                  const label = stepLabel(m[1]!);
                  progress.report({ message: label });
                  this.setStatus({ kind: "running", title, step: label });
                }
              }
            },
          });
        },
      );
    } finally {
      this.current = undefined;
      this.changed.fire(false);
    }
  }

  private startFailed(what: string, e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    this.output.appendLine(`[error] Could not start ${what}: ${message}`);
    void vscode.window.showErrorMessage(`Could not start ${what}: ${message}`);
    this.setStatus({ kind: "idle" });
  }

  private reportProgram(title: string, r: RunResult, p: ProgramResult) {
    const secs = Math.round(r.durationMs / 1000);
    this.output.appendLine(`===== ${title}: ${p.outcome} (exit ${r.exitCode ?? r.signal}, ${secs} s) =====`);
    if (p.outcome === "passed") {
      void vscode.window.showInformationMessage(`Libero: ${title} — ${p.message}`);
    } else if (p.outcome === "cancelled") {
      void vscode.window.showWarningMessage(
        `Libero: ${title} cancelled. An interrupted PROGRAM or ERASE can leave the device unprogrammed.`,
      );
    } else {
      void vscode.window.showErrorMessage(`Libero: ${title} — ${p.message}`, "Show Log").then((c) => {
        if (c) {
          this.showLog();
        }
      });
    }
  }

  private report(title: string, r: RunResult, hint?: string) {
    const secs = Math.round(r.durationMs / 1000);
    const failed = r.parsed.steps.find((s) => s.status === "failed");
    this.output.appendLine(
      `===== ${title}: ${r.cancelled ? "cancelled" : r.success ? "succeeded" : "failed"} (exit ${r.exitCode ?? r.signal}, ${secs} s) =====`,
    );
    if (r.cancelled) {
      void vscode.window.showWarningMessage(
        `Libero: ${title} cancelled. The project keeps the steps that finished.`,
      );
    } else if (!r.success) {
      const firstError = r.parsed.messages.find((m) => m.severity === "error")?.message;
      const where = failed ? `${stepLabel(failed.name)} failed` : "failed";
      void vscode.window
        .showErrorMessage(
          `Libero: ${title} — ${where}${firstError ? `: ${firstError}` : ""}${hint ? ` ${hint}` : ""}`,
          "Show Log",
          "Show Problems",
        )
        .then((c) => {
          if (c === "Show Log") {
            this.showLog();
          } else if (c === "Show Problems") {
            void vscode.commands.executeCommand("workbench.actions.view.problems");
          }
        });
    } else {
      void vscode.window.setStatusBarMessage(`$(check) Libero: ${title} done (${secs} s)`, 5000);
    }
  }

  private async publishDiagnostics(r: RunResult, replace: boolean) {
    const project = this.service.state.project;
    if (!project) {
      return;
    }
    let messages: LogMessage[] = [...r.parsed.messages];
    if (r.parsed.steps.some((s) => s.name === "SYNTHESIZE" && s.status !== "running")) {
      const own = new Set(project.files.filter((f) => !f.generated).map((f) => f.path));
      for (const srr of await synthesisReports(project.projectDir, project.activeRoot?.module)) {
        messages.push(...parseSynplifyMessages(await fs.readFile(srr, "utf8"), { onlyFiles: own }));
      }
    }
    messages = dedupeMessages(messages);
    if (replace) {
      this.diagnostics.clear();
    }
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const m of messages) {
      if (!m.file || m.line === undefined || m.severity === "info") {
        continue;
      }
      const line = Math.max(0, m.line - 1);
      const startCol = Math.max(0, (m.column ?? 1) - 1);
      const endLine = Math.max(line, (m.endLine ?? m.line) - 1);
      const endCol = m.endColumn !== undefined ? Math.max(0, m.endColumn - 1) : Number.MAX_SAFE_INTEGER;
      const d = new vscode.Diagnostic(
        new vscode.Range(line, startCol, endLine, endCol),
        m.message,
        m.severity === "error" ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
      );
      d.source = m.source === "synplify" ? "Synplify" : "Libero";
      if (m.code) {
        d.code = m.code;
      }
      const list = byFile.get(m.file) ?? [];
      list.push(d);
      byFile.set(m.file, list);
    }
    for (const [file, list] of byFile) {
      this.diagnostics.set(vscode.Uri.file(file), list);
    }
  }

  private setStatus(s: Status) {
    this.status = s;
    this.render();
  }

  private render() {
    const s = this.status;
    const item = this.statusItem;
    if (s.kind === "running") {
      item.text = `$(sync~spin) Libero: ${s.step ?? s.title}`;
      item.tooltip = `${s.title} — click to cancel`;
      item.command = "libero.cancelJob";
      item.backgroundColor = undefined;
    } else if (s.kind === "done") {
      const r = s.result;
      const failed = r.parsed.steps.find((x) => x.status === "failed");
      item.text = r.cancelled
        ? `$(circle-slash) Libero: cancelled`
        : r.success
          ? `$(check) Libero: ${s.title}`
          : `$(error) Libero: ${failed ? stepLabel(failed.name) : s.title} failed`;
      item.tooltip = `${s.title}: ${r.success ? "succeeded" : r.cancelled ? "cancelled" : "failed"} in ${Math.round(r.durationMs / 1000)} s — click for the log`;
      item.command = "libero.showJobLog";
      item.backgroundColor =
        !r.success && !r.cancelled ? new vscode.ThemeColor("statusBarItem.errorBackground") : undefined;
    } else {
      item.text = "$(circuit-board) Libero";
      item.tooltip = "No job has run yet — click for the log";
      item.command = "libero.showJobLog";
      item.backgroundColor = undefined;
    }
  }

  dispose() {
    this.current?.abort();
    this.output.dispose();
    this.diagnostics.dispose();
    this.statusItem.dispose();
    this.changed.dispose();
  }
}

/** Synplify's report for the root (synthesis/<root>.srr), or any .srr when the root is unknown. */
async function synthesisReports(projectDir: string, root: string | undefined): Promise<string[]> {
  const dir = path.join(projectDir, "synthesis");
  if (root) {
    const p = path.join(dir, `${root}.srr`);
    try {
      await fs.access(p);
      return [p];
    } catch {
      return [];
    }
  }
  try {
    return (await fs.readdir(dir)).filter((f) => f.endsWith(".srr")).map((f) => path.join(dir, f));
  } catch {
    return [];
  }
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
