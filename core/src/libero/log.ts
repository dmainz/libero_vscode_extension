import { MARKER } from "./job";

/**
 * Parsers for Libero batch logs and Synplify reports. Formats seen in 2026.1
 * (fixtures under test/fixtures/2026.1/logs/):
 *
 *   build_design_hierarchy  Error:syntax error near '(': /p/stimulus/tb.v(54)
 *   check_hdl               Error: 'x' is not declared (VERI-1128) <a href="liberoaction://...">/p/hdl/top.v(40)</a>
 *   general                 Error:  The command 'run_tool' failed.
 *                           Warning:  You are about to ...
 *   Synplify (.srr)         @W: CL156 :"/p/hdl/top.v":42:53:42:66|Input undeclared_sig ...
 */

export type Severity = "error" | "warning" | "info";

export interface LogMessage {
  severity: Severity;
  message: string;
  /** Tool message code, e.g. VERI-1128 or CL156. */
  code?: string;
  file?: string;
  /** 1-based. */
  line?: number;
  /** 1-based. */
  column?: number;
  endLine?: number;
  endColumn?: number;
  /** 1-based line in the log the message came from. */
  logLine: number;
  source: "libero" | "synplify";
}

export type StepStatus = "running" | "passed" | "failed";

export interface StepResult {
  name: string;
  status: StepStatus;
}

export interface JobLog {
  messages: LogMessage[];
  steps: StepResult[];
  /** The project opened (marker after open_project). */
  projectOpened: boolean;
  /** The job reached its last line (after save/close). */
  jobDone: boolean;
}

/** Libero lines that carry no information for the user. */
const NOISE = [
  /^The Execute Script command (succeeded|failed)\.$/,
  /^Failure when executing Tcl script\./,
  /^Error running (TCL )?script$/i,
  /^Line \d+$/,
  new RegExp(`${MARKER} step .* failed`),
];

const SEVERITY: Record<string, Severity> = { error: "error", warning: "warning", info: "info" };

export function parseLiberoLog(text: string): JobLog {
  const messages: LogMessage[] = [];
  const steps: StepResult[] = [];
  let projectOpened = false;
  let jobDone = false;
  const lines = text.split(/\r?\n/);

  lines.forEach((raw, i) => {
    const line = raw.trimEnd();
    if (line.startsWith(MARKER)) {
      // "@@LIBEROEXT <event> [<step>] [detail...]": the step name is one word.
      const [, event, name = ""] = line.split(/\s+/);
      if (event === "step-begin") {
        steps.push({ name, status: "running" });
      } else if (event === "step-pass" || event === "step-fail") {
        const s = [...steps].reverse().find((x) => x.name === name && x.status === "running");
        if (s) {
          s.status = event === "step-pass" ? "passed" : "failed";
        }
      } else if (event === "project-open") {
        projectOpened = true;
      } else if (event === "job-done") {
        jobDone = true;
      }
      return;
    }
    const m = /^(Error|Warning|Info)\s*:\s*(.*)$/i.exec(line);
    if (!m) {
      return;
    }
    const severity = SEVERITY[m[1]!.toLowerCase()]!;
    // FlashPro Express prints dialog text with its button: "... doesn't exist.  [OK]".
    let body = m[2]!.trim().replace(/\s*\[OK\]$/, "");
    if (NOISE.some((re) => re.test(body))) {
      return;
    }
    const msg: LogMessage = { severity, message: body, logLine: i + 1, source: "libero" };

    // check_hdl: "<msg> (VERI-1128) <a href=...>/path(40)</a>"
    const link = /^(.*?)\s*(?:\((VERI-\d+|VHDL-\d+|[A-Z]+-\d+)\))?\s*<a [^>]*>(.+)\((\d+)\)<\/a>\s*$/.exec(
      body,
    );
    if (link) {
      msg.message = link[1]!;
      msg.code = link[2];
      msg.file = link[3];
      msg.line = Number(link[4]);
    } else {
      // build_design_hierarchy: "<msg>: /path/file.v(54)"
      const loc = /^(.*):\s+((?:[A-Za-z]:)?[\\/][^()]*?)\((\d+)\)\s*$/.exec(body);
      if (loc) {
        body = loc[1]!;
        msg.message = body;
        msg.file = loc[2];
        msg.line = Number(loc[3]);
      }
    }
    messages.push(msg);
  });

  return { messages, steps, projectOpened, jobDone };
}

export interface SynplifyOptions {
  /** Report warnings and notes only for these files (absolute paths). Errors are always reported. */
  onlyFiles?: ReadonlySet<string>;
  /** Include @N notes. Default false. */
  includeNotes?: boolean;
}

const SYN_RE = /^@([EWNI]):\s*([A-Z]{2}\d+)?\s*:\s*(?:"([^"]+)":(\d+):(\d+):(\d+):(\d+))?\s*\|\s*(.*)$/;

/** Parse Synplify @E/@W/@N lines from a .srr report or synplify.log. */
export function parseSynplifyMessages(text: string, options: SynplifyOptions = {}): LogMessage[] {
  const out: LogMessage[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const m = SYN_RE.exec(line.trimEnd());
    if (!m) {
      return;
    }
    const kind = m[1]!;
    const severity: Severity = kind === "E" ? "error" : kind === "W" ? "warning" : "info";
    if (severity === "info" && !options.includeNotes) {
      return;
    }
    const file = m[3];
    if (severity !== "error" && options.onlyFiles && (!file || !options.onlyFiles.has(file))) {
      return;
    }
    const msg: LogMessage = { severity, message: m[8]!.trim(), logLine: i + 1, source: "synplify" };
    if (m[2]) {
      msg.code = m[2];
    }
    if (file) {
      msg.file = file;
      msg.line = Number(m[4]);
      msg.column = Number(m[5]);
      msg.endLine = Number(m[6]);
      msg.endColumn = Number(m[7]);
    }
    out.push(msg);
  });
  return out;
}

/** Remove repeated messages (Libero prints some twice, e.g. once per open). */
export function dedupeMessages(messages: LogMessage[]): LogMessage[] {
  const seen = new Set<string>();
  return messages.filter((m) => {
    const k = `${m.severity}|${m.file ?? ""}|${m.line ?? ""}|${m.code ?? ""}|${m.message}`;
    if (seen.has(k)) {
      return false;
    }
    seen.add(k);
    return true;
  });
}
