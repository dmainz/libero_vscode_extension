import { promises as fs } from "node:fs";
import * as path from "node:path";

/**
 * Detects a Libero session (GUI or batch) that has the project open.
 *
 * Observed in 2026.1 (docs/spikes/M1-batch-jobs.md):
 *  - open_project creates `<project>/tooldata/libero.<pid>`, with content such as
 *    "libero\n1\nlibero,<pid>:<port>:0"; close_project removes it.
 *  - A killed job leaves the file behind (its pid is then dead).
 *  - On Linux the libero_bin process keeps the .prjx open as a file descriptor.
 * Seen with batch mode; assumed (to verify) to hold for the GUI too.
 */

export interface LiberoSession {
  pid: number;
  /** The tooldata marker, when the session was found through one. */
  markerPath?: string;
  /** How the session was found. */
  evidence: "marker" | "open-file";
}

export interface SessionScan {
  /** Live sessions that have this project open. */
  open: LiberoSession[];
  /** Markers left by sessions that no longer run (e.g. a killed job). Not removed: Libero owns them. */
  stale: string[];
}

export interface SessionHost {
  platform: NodeJS.Platform;
  readdir(dir: string): Promise<string[]>;
  isAlive(pid: number): boolean;
  /** Process command line (Linux), or undefined when unknown. */
  cmdline(pid: number): Promise<string | undefined>;
  /** Pids whose open files include `file` (Linux /proc scan), or undefined when unsupported. */
  pidsHolding(file: string): Promise<number[] | undefined>;
}

export const nodeSessionHost: SessionHost = {
  platform: process.platform,
  async readdir(dir) {
    try {
      return await fs.readdir(dir);
    } catch {
      return [];
    }
  },
  isAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "EPERM";
    }
  },
  async cmdline(pid) {
    if (process.platform !== "linux") {
      return undefined;
    }
    try {
      return (await fs.readFile(`/proc/${pid}/cmdline`, "utf8")).replace(/\0/g, " ");
    } catch {
      return undefined;
    }
  },
  async pidsHolding(file) {
    if (process.platform !== "linux") {
      return undefined;
    }
    const target = path.resolve(file);
    const out: number[] = [];
    for (const entry of await nodeSessionHost.readdir("/proc")) {
      if (!/^\d+$/.test(entry)) {
        continue;
      }
      let comm = "";
      try {
        comm = await fs.readFile(`/proc/${entry}/comm`, "utf8");
      } catch {
        continue;
      }
      if (!/libero/i.test(comm)) {
        continue;
      }
      for (const fd of await nodeSessionHost.readdir(`/proc/${entry}/fd`)) {
        try {
          if ((await fs.readlink(`/proc/${entry}/fd/${fd}`)) === target) {
            out.push(Number(entry));
            break;
          }
        } catch {
          // fd closed meanwhile
        }
      }
    }
    return out;
  },
};

const MARKER_RE = /^libero\.(\d+)$/;

export async function scanSessions(
  projectDir: string,
  prjxPath: string,
  host: SessionHost = nodeSessionHost,
): Promise<SessionScan> {
  const open: LiberoSession[] = [];
  const stale: string[] = [];
  const tooldata = path.join(projectDir, "tooldata");
  for (const name of await host.readdir(tooldata)) {
    const m = MARKER_RE.exec(name);
    if (!m) {
      continue;
    }
    const pid = Number(m[1]);
    const markerPath = path.join(tooldata, name);
    let alive = host.isAlive(pid);
    if (alive) {
      // Guard against pid reuse where we can see the process name.
      const cmd = await host.cmdline(pid);
      if (cmd !== undefined && !/libero/i.test(cmd)) {
        alive = false;
      }
    }
    if (alive) {
      open.push({ pid, markerPath, evidence: "marker" });
    } else {
      stale.push(markerPath);
    }
  }
  for (const pid of (await host.pidsHolding(prjxPath)) ?? []) {
    if (!open.some((s) => s.pid === pid)) {
      open.push({ pid, evidence: "open-file" });
    }
  }
  return { open, stale };
}
