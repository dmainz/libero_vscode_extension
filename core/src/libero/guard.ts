import type { LiberoProject } from "../project/model";
import type { LiberoInstall } from "./install";
import type { SessionScan } from "./session";
import { relateVersions } from "./version";

/**
 * Whether a job may run now. The extension asks the user when the answer is "confirm"
 * and refuses on "blocked".
 */
export type JobCheck =
  | { verdict: "ok" }
  | { verdict: "confirm-convert"; message: string }
  | { verdict: "blocked"; reason: "no-install" | "project-newer" | "session-open"; message: string };

export function checkJob(
  project: LiberoProject,
  install: LiberoInstall | undefined,
  sessions: SessionScan,
): JobCheck {
  if (!install) {
    return {
      verdict: "blocked",
      reason: "no-install",
      message: "No Libero install found. Set libero.installPath.",
    };
  }
  if (sessions.open.length > 0) {
    const pids = sessions.open.map((s) => s.pid).join(", ");
    return {
      verdict: "blocked",
      reason: "session-open",
      message: `${project.name} is open in Libero (process ${pids}). Close it in Libero before running a job.`,
    };
  }
  const rel = relateVersions(project.liberoRelease, install.release || install.version);
  if (rel === "projectNewer") {
    return {
      verdict: "blocked",
      reason: "project-newer",
      message: `${project.name} was saved by Libero ${project.liberoRelease}, newer than this install (${install.release}).`,
    };
  }
  if (rel === "projectOlder") {
    return {
      verdict: "confirm-convert",
      message: `${project.name} was saved by Libero ${project.liberoRelease}. Running a job converts it to ${install.release}. Libero will write a backup archive first.`,
    };
  }
  return { verdict: "ok" };
}
