import { mkdtempSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildProject,
  exportJobSpec,
  findProgrammingJobs,
  generateProgramScript,
  parseLiberoLog,
  parseProgrammers,
  programResult,
  runJob,
  type LiberoInstall,
  type RunResult,
} from "../src";
import { fixture } from "./fixtures";

const PRJX = "/work/project0/project0.prjx";
const project = buildProject(readFileSync(fixture("2026.1", "project0", "project0.prjx"), "utf8"), PRJX);
const log = (name: string) => readFileSync(fixture("2026.1", "logs", name), "utf8");

function result(text: string, over: Partial<RunResult> = {}): RunResult {
  const parsed = parseLiberoLog(text);
  return {
    exitCode: 1,
    signal: null,
    cancelled: false,
    success: false,
    log: text,
    parsed,
    scriptPath: "/tmp/job.tcl",
    durationMs: 1,
    ...over,
  };
}

// Full generated text: golden files export-prog-job.tcl, fpexpress-*.tcl (golden.test.ts).
describe("exportJobSpec", () => {
  it("refuses a project without a root module", () => {
    expect(() => exportJobSpec({ ...project, activeRoot: undefined })).toThrow(/root module/);
  });
});

describe("generateProgramScript", () => {
  it("asks for one programmer only when none is named", () => {
    const base = { jobFile: "/j.job", workDir: "/w", device: "MPFS250T", action: "PROGRAM" } as const;
    expect(generateProgramScript(base)).toContain("many-programmers");
    expect(generateProgramScript({ ...base, programmer: "S200XTYQWQ" })).not.toContain("many-programmers");
  });
});

describe("programResult", () => {
  it("recognises no programmer (real FlashPro Express output)", () => {
    const r = programResult(result(log("fpexpress-no-programmer.log")), { action: "VERIFY" });
    expect(r.outcome).toBe("no-programmer");
  });

  it("generated script, no programmer (real output)", () => {
    const r = programResult(result(log("fpexpress-generated-no-programmer.log")), { action: "VERIFY" });
    expect(r.outcome).toBe("no-programmer");
  });

  it("device name comes from the created .pro, not the .prjx die (real output)", () => {
    // Run with the find-programmer step removed and fallback device PA5SOC250T.
    const text = log("fpexpress-device-from-pro.log");
    expect(text).toContain("@@LIBEROEXT device MPFS250T");
    expect(text).not.toContain("You must specify the device name");
    expect(programResult(result(text), { action: "VERIFY" }).outcome).toBe("no-programmer");
  });

  it("missing work folder: message without the dialog button (real output)", () => {
    const r = programResult(result(log("fpexpress-missing-workdir.log")), { action: "VERIFY" });
    expect(r).toMatchObject({
      outcome: "failed",
      message: "VERIFY failed: Folder '/fixture-root/fpe2' doesn't exist.",
    });
  });

  it("an invalid action is a plain failure (real output)", () => {
    // The uncaught failure in this log is run_selected_actions without a programmer.
    const text = log("fpexpress-actions-uncaught.log");
    expect(text).toContain("The action 'BOGUS' is not supported.");
    expect(programResult(result(text), { action: "PROGRAM" }).outcome).toBe("no-programmer");
  });

  // Synthetic: no board yet, so there is no real passing log (plan M2, waits on hardware).
  it("passes on success", () => {
    const text = [
      "@@LIBEROEXT job-begin",
      "@@LIBEROEXT step-begin run-action",
      "@@LIBEROEXT step-pass run-action",
      "@@LIBEROEXT job-done",
    ].join("\n");
    expect(programResult(result(text, { exitCode: 0, success: true }), { action: "PROGRAM" }).outcome).toBe(
      "passed",
    );
  });

  it("several programmers without a choice (synthetic)", () => {
    const text = [
      "@@LIBEROEXT step-begin find-programmer",
      "@@LIBEROEXT programmers {1380217 FP6} {S200XTYQWQ FP5}",
      "@@LIBEROEXT many-programmers",
      "@@LIBEROEXT step-fail find-programmer",
    ].join("\n");
    const r = programResult(result(text), { action: "PROGRAM" });
    expect(r.outcome).toBe("many-programmers");
    expect(r.programmers).toEqual(["1380217 FP6", "S200XTYQWQ FP5"]);
  });

  it("other failures carry the first error", () => {
    const text = [
      "@@LIBEROEXT step-begin run-action",
      "Error: Device ID mismatch.",
      "@@LIBEROEXT step-fail run-action",
    ].join("\n");
    const r = programResult(result(text), { action: "PROGRAM" });
    expect(r).toMatchObject({ outcome: "failed", message: "PROGRAM failed: Device ID mismatch." });
  });

  it("cancelled", () => {
    expect(programResult(result("", { cancelled: true }), { action: "ERASE" }).outcome).toBe("cancelled");
  });
});

describe("parseProgrammers", () => {
  it("reads the documented list format", () => {
    expect(parseProgrammers("@@LIBEROEXT programmers {1380217 FP6}")).toEqual(["1380217 FP6"]);
    expect(parseProgrammers("no marker")).toEqual([]);
  });
});

describe("findProgrammingJobs", () => {
  it("lists .job files in designer/*/export, newest first", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "libero-jobs-"));
    const exp = path.join(dir, "designer", "top", "export");
    mkdirSync(exp, { recursive: true });
    writeFileSync(path.join(exp, "old.job"), "");
    writeFileSync(path.join(exp, "new.job"), "");
    writeFileSync(path.join(exp, "project0.stp"), "");
    utimesSync(path.join(exp, "old.job"), new Date(2020, 1, 1), new Date(2020, 1, 1));
    const jobs = await findProgrammingJobs(dir);
    expect(jobs.map((j) => path.basename(j.path))).toEqual(["new.job", "old.job"]);
    expect(await findProgrammingJobs(path.join(dir, "missing"))).toEqual([]);
  });
});

describe("runJob with FlashPro Express", () => {
  it("fails clearly when the install has no FlashPro Express", async () => {
    const install: LiberoInstall = {
      root: "/opt/x",
      libero: "/opt/x/libero",
      release: "",
      version: "",
      source: "setting",
    };
    await expect(runJob({ install, tool: "fpexpress", script: "" })).rejects.toThrow(
      /FlashPro Express was not found/,
    );
  });
});
