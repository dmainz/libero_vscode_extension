import { describe, expect, it } from "vitest";
import { scanSessions, type SessionHost } from "../src";

function host(
  o: Partial<SessionHost> & { files?: string[]; alive?: number[]; cmd?: Record<number, string> },
): SessionHost {
  return {
    platform: "linux",
    readdir: async () => o.files ?? [],
    isAlive: (pid) => (o.alive ?? []).includes(pid),
    cmdline: async (pid) => o.cmd?.[pid],
    pidsHolding: o.pidsHolding ?? (async () => []),
  };
}

describe("scanSessions", () => {
  it("reports a live tooldata/libero.<pid> marker as an open session", async () => {
    const s = await scanSessions(
      "/p",
      "/p/p.prjx",
      host({
        files: ["libero.10416", "other"],
        alive: [10416],
        cmd: { 10416: "/opt/x/bin64/libero_bin SCRIPT:/j.tcl" },
      }),
    );
    expect(s.open).toEqual([{ pid: 10416, markerPath: "/p/tooldata/libero.10416", evidence: "marker" }]);
    expect(s.stale).toEqual([]);
  });

  it("treats a marker with a dead pid as stale (left by a killed job)", async () => {
    const s = await scanSessions("/p", "/p/p.prjx", host({ files: ["libero.9599"] }));
    expect(s.open).toEqual([]);
    expect(s.stale).toEqual(["/p/tooldata/libero.9599"]);
  });

  it("treats a reused pid that is not Libero as stale", async () => {
    const s = await scanSessions(
      "/p",
      "/p/p.prjx",
      host({ files: ["libero.42"], alive: [42], cmd: { 42: "/usr/bin/bash" } }),
    );
    expect(s.open).toEqual([]);
  });

  it("adds processes holding the .prjx open", async () => {
    const s = await scanSessions("/p", "/p/p.prjx", host({ pidsHolding: async () => [77] }));
    expect(s.open).toEqual([{ pid: 77, evidence: "open-file" }]);
  });
});
