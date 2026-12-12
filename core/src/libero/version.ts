/** Compare dotted version strings numerically ("2025.2" < "2026.1" < "2026.1.0.17"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) {
      return d < 0 ? -1 : 1;
    }
  }
  return 0;
}

/**
 * How a project's Libero release relates to the install that would open it.
 *  - same:          safe to open
 *  - projectOlder:  Libero converts the project on open (ask first, back up)
 *  - projectNewer:  this install cannot open the project
 *  - unknown:       one of the versions is missing
 */
export type VersionRelation = "same" | "projectOlder" | "projectNewer" | "unknown";

/**
 * Compare at release granularity (year.minor), matching the .prjx `KEY LIBERO` field.
 * Assumption to verify (open question in the plan): service packs within one release
 * do not trigger conversion.
 */
export function relateVersions(projectRelease: string, installRelease: string): VersionRelation {
  if (!projectRelease || !installRelease) {
    return "unknown";
  }
  const c = compareVersions(releaseOf(projectRelease), releaseOf(installRelease));
  return c === 0 ? "same" : c < 0 ? "projectOlder" : "projectNewer";
}

/** "2026.1.0.17" → "2026.1"; "v2024.2" → "2024.2". */
export function releaseOf(version: string): string {
  return version.replace(/^v/i, "").split(".").slice(0, 2).join(".");
}
