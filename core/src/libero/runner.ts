import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { LiberoInstall } from "./install";
import { parseLiberoLog, type JobLog } from "./log";

/**
 * Runs a generated Tcl job with `libero SCRIPT:<file>` (or `FPExpress SCRIPT:<file>`) in a child process.
 *
 * Success = exit code 0 AND the job-done marker AND no failed step. stderr is log
 * text, never a failure signal by itself (plan: Ubuntu /etc/redhat-release quirk).
 *
 * Cancel: on Linux/macOS the job runs in its own process group; the whole group gets
 * SIGTERM, then SIGKILL after `killGraceMs`. Observed in 2026.1: libero_bin outlives
 * SIGTERM by more than 5 s, and a killed job leaves `tooldata/libero.<pid>` behind
 * (see session.ts) but the project still opens.
 */

export interface RunOptions {
  install: LiberoInstall;
  /** Which program runs the script. Default libero. */
  tool?: "libero" | "fpexpress";
  /** Tcl text of the job. */
  script: string;
  /** Value for LM_LICENSE_FILE; empty or undefined keeps the inherited environment. */
  licenseFile?: string;
  env?: NodeJS.ProcessEnv;
  onOutput?: (text: string, stream: "stdout" | "stderr") => void;
  signal?: AbortSignal;
  /** Time between SIGTERM and SIGKILL on cancel. Default 15 s. */
  killGraceMs?: number;
  /** Override the command line (tests). Receives the script path. */
  command?: (scriptPath: string) => { file: string; args: string[] };
  /** Keep the script file after the run (for debugging). Default false. */
  keepScript?: boolean;
}

export interface RunResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  cancelled: boolean;
  success: boolean;
  /** Combined stdout and stderr, in arrival order. */
  log: string;
  parsed: JobLog;
  scriptPath: string;
  durationMs: number;
  /** Process id of the launched command (the wrapper script, not libero_bin). */
  pid?: number;
}

export async function runJob(options: RunOptions): Promise<RunResult> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "libero-job-"));
  const scriptPath = path.join(dir, "job.tcl");
  await fs.writeFile(scriptPath, options.script, "utf8");

  const env: NodeJS.ProcessEnv = { ...process.env, ...options.env };
  if (options.licenseFile) {
    env.LM_LICENSE_FILE = options.licenseFile;
  }
  const exe = options.tool === "fpexpress" ? options.install.fpExpress : options.install.libero;
  if (!exe && !options.command) {
    await fs.rm(dir, { recursive: true, force: true });
    throw new Error(`FlashPro Express was not found in ${options.install.root}.`);
  }
  const cmd = options.command?.(scriptPath) ?? { file: exe!, args: [`SCRIPT:${scriptPath}`] };
  const isWin = process.platform === "win32";
  const started = Date.now();
  let log = "";
  let cancelled = false;

  try {
    const { exitCode, signal, pid } = await new Promise<{
      exitCode: number | null;
      signal: NodeJS.Signals | null;
      pid?: number;
    }>((resolve, reject) => {
      const child = spawn(cmd.file, cmd.args, { cwd: dir, env, detached: !isWin, windowsHide: true });
      let killTimer: NodeJS.Timeout | undefined;
      const onData = (stream: "stdout" | "stderr") => (b: Buffer) => {
        const text = b.toString("utf8");
        log += text;
        options.onOutput?.(text, stream);
      };
      child.stdout.on("data", onData("stdout"));
      child.stderr.on("data", onData("stderr"));

      const cancel = () => {
        if (cancelled || child.exitCode !== null || child.pid === undefined) {
          return;
        }
        cancelled = true;
        options.onOutput?.("\n[cancelling job]\n", "stderr");
        killTree(child.pid, "SIGTERM", isWin);
        killTimer = setTimeout(() => killTree(child.pid!, "SIGKILL", isWin), options.killGraceMs ?? 15000);
      };
      if (options.signal?.aborted) {
        queueMicrotask(cancel);
      }
      options.signal?.addEventListener("abort", cancel, { once: true });

      child.on("error", (e) => {
        options.signal?.removeEventListener("abort", cancel);
        reject(e);
      });
      child.on("close", (code, sig) => {
        clearTimeout(killTimer);
        options.signal?.removeEventListener("abort", cancel);
        if (cancelled && !isWin && child.pid !== undefined) {
          // The wrapper exited; make sure nothing in the group outlives it.
          killTree(child.pid, "SIGKILL", isWin);
        }
        resolve({ exitCode: code, signal: sig, pid: child.pid });
      });
    });

    const parsed = parseLiberoLog(log);
    const success =
      !cancelled && exitCode === 0 && parsed.jobDone && !parsed.steps.some((s) => s.status === "failed");
    return {
      exitCode,
      signal,
      cancelled,
      success,
      log,
      parsed,
      scriptPath,
      durationMs: Date.now() - started,
      pid,
    };
  } finally {
    if (!options.keepScript) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
}

function killTree(pid: number, sig: NodeJS.Signals, isWin: boolean) {
  try {
    if (isWin) {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    } else {
      process.kill(-pid, sig);
    }
  } catch {
    // Already gone.
  }
}
