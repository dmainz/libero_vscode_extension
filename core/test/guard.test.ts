import { describe, expect, it } from "vitest";
import { buildProject, checkJob, type LiberoInstall } from "../src";

const install: LiberoInstall = {
  root: "/x",
  libero: "/x/libero",
  release: "2026.1",
  version: "2026.1.0.17",
  source: "setting",
};
const project = (release: string) => buildProject(`KEY LIBERO "${release}"\n`, "/p/p.prjx");
const none = { open: [], stale: [] };

describe("checkJob", () => {
  it("allows a job on a same-release project", () => {
    expect(checkJob(project("2026.1"), install, none)).toEqual({ verdict: "ok" });
  });
  it("asks before converting an older project", () => {
    expect(checkJob(project("2025.2"), install, none).verdict).toBe("confirm-convert");
  });
  it("blocks a newer project, a missing install and an open session", () => {
    expect(checkJob(project("2026.2"), install, none)).toMatchObject({
      verdict: "blocked",
      reason: "project-newer",
    });
    expect(checkJob(project("2026.1"), undefined, none)).toMatchObject({
      verdict: "blocked",
      reason: "no-install",
    });
    expect(
      checkJob(project("2026.1"), install, { open: [{ pid: 5, evidence: "marker" }], stale: [] }),
    ).toMatchObject({
      verdict: "blocked",
      reason: "session-open",
    });
  });
});
