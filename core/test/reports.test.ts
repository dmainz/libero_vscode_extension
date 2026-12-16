import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  countLogMessages,
  findDeclaration,
  hdlModuleFor,
  leafCandidates,
  locateTimingPin,
  parseHdl,
  parseReport,
  parseTimingReport,
  parseUtilizationReport,
  parseVerilogNetlist,
  readBuildSummary,
  reportNumber,
  splitTimingPin,
  totalWarnings,
  worstSlack,
} from "../src";
import { fixture } from "./fixtures";

const dir = fixture("2026.1", "reports");
const read = (f: string) => readFileSync(path.join(dir, f), "utf8");
const timing = (f: string) => parseTimingReport(parseReport(read(f)));

describe("report reader", () => {
  it("reads Libero's XML and its HTML rendering into the same sections", () => {
    const xml = parseReport(read("compile-resources.xml"));
    const html = parseReport(read("compile-resources-gui.html"));
    expect(xml.title).toBe("Compile Report");
    expect(html.title).toBe("Compile Report");
    const names = (d: typeof xml) => d.items.flatMap((i) => (i.kind === "section" ? [i.section.name] : []));
    expect(names(xml).slice(0, 4)).toEqual(["Device Selection", "Source Files", "Options", "Resource Usage"]);
    expect(names(html).slice(0, 4)).toEqual(names(xml).slice(0, 4));
  });

  it("parses numbers and leaves N/A, N/C and blanks undefined", () => {
    expect(reportNumber("-0.242")).toBe(-0.242);
    expect(reportNumber("12.50")).toBe(12.5);
    for (const s of ["N/A", "N/C", "", "-", undefined]) {
      expect(reportNumber(s)).toBeUndefined();
    }
  });
});

describe("utilization report", () => {
  it.each(["compile-resources.xml", "compile-resources-gui.html"])(
    "reads device and resources from %s",
    (f) => {
      const u = parseUtilizationReport(parseReport(read(f)));
      expect(u.device["Family"]).toBe("PolarFireSoC");
      expect(u.device["Package"]).toBe("FCG1152");
      expect(u.resources.map((r) => r.type).slice(0, 4)).toEqual([
        "4LUT",
        "DFF",
        "User I/O",
        "Single-ended I/O",
      ]);
      expect(u.resources[3]!.level).toBe(1);
      expect(u.resources[0]!.total).toBe(254196);
    },
  );

  it("keeps the counts as written", () => {
    const u = parseUtilizationReport(parseReport(read("compile-resources.xml")));
    expect(u.resources.find((r) => r.type === "User I/O")).toEqual({
      type: "User I/O",
      used: 60,
      total: 372,
      percent: 16.13,
      level: 0,
    });
  });
});

describe("timing report", () => {
  it("reads the per-clock summary of a failing setup report", () => {
    const t = timing("max-timing-fail.xml");
    expect(t.analysis).toBe("max");
    expect(t.violations).toBe(false);
    expect(t.corners).toEqual(["slow_lv_lt", "fast_hv_lt", "slow_lv_ht"]);
    expect(t.clocks).toEqual([
      { name: "clk_a", period: 1.6, frequency: 625, worstSlack: -0.242, corner: "slow_lv_ht" },
      { name: "clk_b", period: 5, frequency: 200, worstSlack: 4.016, corner: "slow_lv_lt" },
    ]);
    expect(worstSlack(t)).toBe(-0.242);
    expect(worstSlack(timing("max-timing-pass.xml"))).toBe(3.971);
  });

  it("reads path sets per clock domain and the expanded worst path", () => {
    const t = timing("max-timing-fail.xml");
    expect(t.sets.map((s) => `${s.domain}/${s.name}`)).toEqual([
      "clk_a/Register to Register",
      "clk_a/External Setup",
      "clk_b/Register to Register",
    ]);
    const p = t.paths[0]!;
    expect(p).toMatchObject({
      from: "din_r[2]:CLK",
      to: "acc_Z[31]:D",
      slack: -0.242,
      delay: 1.758,
      checkName: "Setup",
      minPeriod: 1.842,
      corner: "slow_lv_ht",
    });
    expect(p.stepSummary).toEqual({
      "data required time": "4.544",
      "data arrival time": "4.786",
      slack: "-0.242",
    });
    expect(p.steps!.length).toBeGreaterThan(3);
    expect(p.steps![2]).toMatchObject({ pin: "clk_a_ibuf/U_IOPAD:PAD", type: "net", net: "clk_a", op: "+" });
    expect(t.paths[1]!.steps).toBeUndefined();
  });

  it("reads hold reports with their Hold column", () => {
    const t = timing("min-timing.xml");
    expect(t.analysis).toBe("min");
    expect(worstSlack(t)).toBe(0.08);
    expect(t.paths[0]).toMatchObject({ checkName: "Hold", check: 0.068, slack: 0.164 });
  });

  it("reads a flat violations report", () => {
    const t = timing("max-violations.xml");
    expect(t.violations).toBe(true);
    expect(t.sets.map((s) => s.name)).toEqual(["Violations"]);
    expect(t.paths.map((p) => p.slack)).toEqual([-0.242, -0.195, -0.191]);
  });

  it("reads the GUI's HTML reports, expanded paths inside their sections", () => {
    const t = timing("max-timing-gui.html");
    expect(t.clocks.map((c) => c.name)).toEqual(["ccc0/PF_CCC_C0_0/pll_inst_0:OUT0", "clk"]);
    // Unconstrained: no required period and N/C slack.
    expect(worstSlack(t)).toBeUndefined();
    expect(t.paths[0]!.steps!.length).toBeGreaterThan(3);
    const min = timing("min-timing-gui.html");
    expect(min.clocks[0]).toMatchObject({ name: "sysclk", worstSlack: 0.2 });
    expect(min.paths[0]!.stepSummary!["slack"]).toBe("0.200");
  });

  it("recognizes the not-generated placeholder", () => {
    expect(timing("not-generated-gui.html").generated).toBe(false);
    expect(timing("max-timing-fail.xml").generated).toBe(true);
  });

  it("splits pin names into instance path, leaf and pin", () => {
    expect(splitTimingPin("u_cnt/q[1]:CLK")).toEqual({ path: ["u_cnt"], leaf: "q[1]", pin: "CLK" });
    expect(splitTimingPin("acc_Z[31]:D")).toEqual({ path: [], leaf: "acc_Z[31]", pin: "D" });
    expect(splitTimingPin("a/b/c")).toEqual({ path: ["a", "b"], leaf: "c" });
    expect(splitTimingPin("clk_a")).toEqual({ path: [], leaf: "clk_a" });
  });
});

describe("timing path source", () => {
  const nl = parseVerilogNetlist(readFileSync(fixture("2026.1", "constraints", "netlist", "top.vm"), "utf8"));
  const hdlFile = path.join(dir, "hdl", "top.v");
  const hdlText = readFileSync(hdlFile, "utf8");
  const modules = parseHdl(hdlText, hdlFile);
  const ctx = { top: "top", modules, netlist: nl, readFile: async () => hdlText };
  const lineOf = (re: RegExp) => hdlText.split("\n").findIndex((l) => re.test(l)) + 1;

  it("maps Synplify's renamed modules back to the HDL module", () => {
    expect(hdlModuleFor("counter_4s", modules)?.name).toBe("counter");
    expect(hdlModuleFor("sync2", modules)?.name).toBe("sync2");
    expect(hdlModuleFor("other", modules)).toBeUndefined();
  });

  it("strips Synplify's suffixes from leaf names", () => {
    expect(leafCandidates("acc_Z[31]")).toEqual(["acc_Z", "acc"]);
    expect(leafCandidates("mix_RNIN8JTL8[2]")).toEqual(["mix_RNIN8JTL8", "mix"]);
    expect(leafCandidates("\\q[0] ")).toEqual(["q"]);
  });

  it("finds the register declaration through the hierarchy", async () => {
    expect(await locateTimingPin("u_cnt/q[1]:CLK", ctx)).toEqual({
      file: hdlFile,
      line: lineOf(/output reg/),
      module: "counter",
      signal: "q",
    });
    expect(await locateTimingPin("u_sync/s1:D", ctx)).toMatchObject({
      line: lineOf(/reg s1, s2/),
      signal: "s1",
    });
    expect(await locateTimingPin("en_async_ibuf:Y", ctx)).toMatchObject({
      line: lineOf(/input {2}wire {7}en_async/),
      signal: "en_async",
    });
  });

  it("falls back to the module line, or nothing for an unknown instance", async () => {
    expect(await locateTimingPin("nothing_here:Q", ctx)).toEqual({
      file: hdlFile,
      line: lineOf(/^module top/),
      module: "top",
    });
    expect(await locateTimingPin("u_missing/q:Q", ctx)).toBeUndefined();
  });

  it("finds VHDL signals and ports", () => {
    const vhdl = [
      "entity e is",
      "  port (clk : in std_logic;",
      "        q : out std_logic);",
      "end;",
      "architecture a of e is",
      "  signal cnt_r : unsigned(3 downto 0);",
      "begin",
      "end;",
    ].join("\n");
    expect(findDeclaration(vhdl, 1, "cnt_r", true)).toBe(6);
    expect(findDeclaration(vhdl, 1, "Q", true)).toBe(3);
  });
});

describe("build summary", () => {
  const setup = () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "libero-reports-"));
    const d = path.join(root, "designer", "top");
    mkdirSync(d, { recursive: true });
    mkdirSync(path.join(root, "synthesis"));
    copyFileSync(path.join(dir, "compile-resources.xml"), path.join(d, "top_compile_netlist_resources.xml"));
    copyFileSync(path.join(dir, "max-timing-fail.xml"), path.join(d, "top_max_timing_multi_corner.xml"));
    copyFileSync(path.join(dir, "min-timing.xml"), path.join(d, "top_min_timing_multi_corner.xml"));
    copyFileSync(
      path.join(dir, "max-violations.xml"),
      path.join(d, "top_max_timing_violations_multi_corner.xml"),
    );
    copyFileSync(path.join(dir, "not-generated-gui.html"), path.join(d, "top_max_timing_slow_lv_ht.html"));
    writeFileSync(
      path.join(root, "synthesis", "top.srr"),
      [
        '@W: CG100 :"/p/component/stub.v":21:13:21:25|pragma detected',
        '@W: CL169 :"/p/hdl/top.v":7:2:7:8|Pruning unused register x',
        '@N: MF248 :"/p/hdl/top.v":1:0:1:5|note',
      ].join("\n"),
    );
    writeFileSync(path.join(d, "top_layout_log.log"), "Placer started\nWarning: something odd\nNo errors\n");
    return { root, d };
  };

  it("collects utilization, worst slacks and warning counts", async () => {
    const { root } = setup();
    const s = await readBuildSummary(root, "top", { ownFiles: new Set(["/p/hdl/top.v"]) });
    expect(s.utilization?.report.resources[0]).toMatchObject({ type: "4LUT", used: 104 });
    expect(s.setupSlack).toBe(-0.242);
    expect(s.holdSlack).toBe(0.08);
    expect(s.violations.max?.report.paths).toHaveLength(3);
    expect(s.violations.min).toBeUndefined();
    expect(s.logs.synthesis).toMatchObject({ warnings: 2, ownWarnings: 1, errors: 0 });
    expect(s.logs.layout).toMatchObject({ warnings: 1, errors: 0 });
    expect(s.logs.compile).toBeUndefined();
    expect(totalWarnings(s)).toBe(2);
    expect(s.timing.max?.stale).toBe(false);
  });

  it("marks reports older than the netlist stale", async () => {
    const { root, d } = setup();
    const vm = path.join(root, "synthesis", "top.vm");
    writeFileSync(vm, "module top(); endmodule\n");
    const old = new Date(Date.now() - 60_000);
    for (const f of ["top_compile_netlist_resources.xml", "top_max_timing_multi_corner.xml"]) {
      utimesSync(path.join(d, f), old, old);
    }
    const later = new Date(Date.now() + 60_000);
    utimesSync(path.join(d, "top_min_timing_multi_corner.xml"), later, later);
    const s = await readBuildSummary(root, "top");
    expect(s.utilization?.stale).toBe(true);
    expect(s.timing.max?.stale).toBe(true);
    expect(s.timing.min?.stale).toBe(false);
  });

  it("prefers the newer of the XML and HTML forms", async () => {
    const { root, d } = setup();
    copyFileSync(path.join(dir, "max-timing-gui.html"), path.join(d, "top_max_timing_multi_corner.html"));
    const old = new Date(Date.now() - 60_000);
    utimesSync(path.join(d, "top_max_timing_multi_corner.xml"), old, old);
    const s = await readBuildSummary(root, "top");
    expect(s.timing.max?.file.endsWith(".html")).toBe(true);
    expect(s.setupSlack).toBeUndefined();
  });

  it("returns an empty summary for a project never built", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "libero-reports-"));
    const s = await readBuildSummary(root, "top");
    expect(s).toMatchObject({ timing: {}, violations: {}, logs: {} });
    expect(s.utilization).toBeUndefined();
  });

  it("counts Error: and Warning: lines in Libero logs", () => {
    expect(countLogMessages("Warning: a\n  warning: b\nError: c\nNo errors or warnings found.\n")).toEqual({
      errors: 1,
      warnings: 2,
    });
  });
});
