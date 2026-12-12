import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dedupeMessages, parseLiberoLog, parseSynplifyMessages } from "../src";
import { fixture } from "./fixtures";

const log = (name: string) => readFileSync(fixture("2026.1", "logs", name), "utf8");

describe("parseLiberoLog", () => {
  it("maps build_design_hierarchy errors to file and line", () => {
    const { messages } = parseLiberoLog(log("hierarchy-and-check-hdl-errors.log"));
    expect(messages).toContainEqual(
      expect.objectContaining({
        severity: "error",
        message: "syntax error near 'reg'",
        file: "/fixture-root/project0/hdl/top.v",
        line: 27,
      }),
    );
  });

  it("maps check_hdl errors with their VERI code, stripping the cross-probe link", () => {
    const { messages } = parseLiberoLog(log("hierarchy-and-check-hdl-errors.log"));
    const undeclared = messages.filter((m) => m.code === "VERI-1128");
    expect(undeclared.map((m) => m.line)).toEqual([40, 41, 42, 43, 47, 50]);
    expect(undeclared[0]).toMatchObject({
      message: "'port_q' is not declared",
      file: "/fixture-root/project0/hdl/top.v",
    });
  });

  it("drops script-runner noise but keeps the real reason", () => {
    const { messages } = parseLiberoLog(log("synthesize-no-root.log"));
    const texts = messages.filter((m) => m.severity === "error").map((m) => m.message);
    expect(texts).toContain("Cannot find module named top::work.");
    expect(texts.some((t) => t.startsWith("The 'SYNTHESIZE' tool run failed"))).toBe(true);
    expect(texts.some((t) => /Execute Script|Failure when executing/.test(t))).toBe(false);
  });

  it("tracks step markers from the build log; the mid-job 'succeeded' line is not success", () => {
    const parsed = parseLiberoLog(log("build-through-export-fail.log"));
    expect(parsed.steps.map((s) => `${s.name}:${s.status}`)).toEqual([
      "SYNTHESIZE:passed",
      "PLACEROUTE:passed",
      "VERIFYTIMING:passed",
      "GENERATEPROGRAMMINGDATA:passed",
      "GENERATEPROGRAMMINGFILE:passed",
      "EXPORT:running",
    ]);
    expect(parsed.jobDone).toBe(false);
    expect(parsed.messages.some((m) => m.message.startsWith("Failed to export single device"))).toBe(true);
  });

  it("dedupes messages Libero prints twice", () => {
    const { messages } = parseLiberoLog(log("synthesize-no-root.log"));
    const d = dedupeMessages(messages);
    expect(d.filter((m) => m.message === "Cannot find module named top::work.")).toHaveLength(1);
  });

  it("reads warnings without a location", () => {
    const { messages } = parseLiberoLog(log("build-through-export-fail.log"));
    const w = messages.find((m) => m.message.startsWith("You are about to 'Generate FPGA Array Data'"));
    expect(w?.severity).toBe("warning");
    expect(w?.file).toBeUndefined();
  });
});

describe("parseSynplifyMessages", () => {
  const srr = log("synplify-top.srr.txt");

  it("parses @W with file, line and column range", () => {
    const m = parseSynplifyMessages(srr).find((x) => x.code === "CL156")!;
    expect(m).toMatchObject({
      severity: "warning",
      file: "/fixture-root/project0/hdl/top.v",
      line: 42,
      column: 53,
      endLine: 42,
      endColumn: 66,
      source: "synplify",
    });
  });

  it("filters warnings to the given files", () => {
    const only = new Set(["/fixture-root/project0/hdl/top.v"]);
    const all = parseSynplifyMessages(srr);
    const mine = parseSynplifyMessages(srr, { onlyFiles: only });
    expect(all.length).toBeGreaterThan(mine.length);
    expect(mine.every((m) => m.file === "/fixture-root/project0/hdl/top.v")).toBe(true);
  });

  it("always keeps errors (shape of an @E line; synthetic, no real @E fixture yet)", () => {
    const text = '@E: CG389 :"/p/hdl/x.v":3:1:3:4|Expecting ;';
    expect(parseSynplifyMessages(text, { onlyFiles: new Set() })).toEqual([
      expect.objectContaining({ severity: "error", code: "CG389", file: "/p/hdl/x.v", line: 3 }),
    ]);
  });
});
