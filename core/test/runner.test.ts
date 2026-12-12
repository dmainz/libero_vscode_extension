import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { MARKER, runJob, type LiberoInstall } from "../src";

const install: LiberoInstall = {
  root: "/x",
  libero: "/x/libero",
  release: "2026.1",
  version: "2026.1.0.17",
  source: "setting",
};
const fake = (scriptPath: string) => ({
  file: process.execPath,
  args: [path.join(__dirname, "fakeLibero.js"), `SCRIPT:${scriptPath}`],
});
const ok = [`puts "${MARKER} project-open"`, `puts "${MARKER} step-begin S"`, `puts "${MARKER} step-pass S"`];

describe("runJob", () => {
  it("succeeds on exit 0 with the job-done marker; stderr text does not fail it", async () => {
    const chunks: string[] = [];
    const r = await runJob({
      install,
      command: fake,
      script: [
        ...ok,
        "#FAKE stderr cat: /etc/redhat-release: No such file",
        `puts "${MARKER} job-done"`,
      ].join("\n"),
      onOutput: (t) => chunks.push(t),
    });
    expect(r.success).toBe(true);
    expect(r.exitCode).toBe(0);
    expect(r.log).toContain("redhat-release");
    expect(chunks.join("")).toContain("job-done");
  });

  it("fails without the job-done marker even on exit 0", async () => {
    const r = await runJob({ install, command: fake, script: ok.join("\n") });
    expect(r.success).toBe(false);
  });

  it("fails on a non-zero exit code", async () => {
    const r = await runJob({
      install,
      command: fake,
      script: [...ok, `puts "${MARKER} job-done"`, "#FAKE exit 1"].join("\n"),
    });
    expect(r).toMatchObject({ success: false, exitCode: 1 });
  });

  it("fails when a step failed", async () => {
    const r = await runJob({
      install,
      command: fake,
      script: [
        `puts "${MARKER} step-begin S"`,
        `puts "${MARKER} step-fail S"`,
        `puts "${MARKER} job-done"`,
      ].join("\n"),
    });
    expect(r.success).toBe(false);
    expect(r.parsed.steps).toEqual([{ name: "S", status: "failed" }]);
  });

  it("passes the license file as LM_LICENSE_FILE", async () => {
    let seen = "";
    await runJob({
      install,
      licenseFile: "1702@host",
      command: (s) => ({
        file: process.execPath,
        args: ["-e", "console.log(process.env.LM_LICENSE_FILE)", s],
      }),
      script: "",
      onOutput: (t) => (seen += t),
    });
    expect(seen.trim()).toBe("1702@host");
  });

  it.skipIf(process.platform === "win32")(
    "cancels: SIGTERM, then SIGKILL after the grace period when the job ignores SIGTERM",
    async () => {
      const ac = new AbortController();
      const p = runJob({
        install,
        command: fake,
        killGraceMs: 300,
        signal: ac.signal,
        script: ["#FAKE ignore-term", `puts "started"`, "#FAKE sleep 20000"].join("\n"),
        onOutput: (t) => t.includes("started") && ac.abort(),
      });
      const r = await p;
      expect(r.cancelled).toBe(true);
      expect(r.success).toBe(false);
      expect(r.signal).toBe("SIGKILL");
    },
    10000,
  );
});
