import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkSdcNetlistObjects,
  moduleAt,
  netlistMatches,
  netlistNames,
  netlistPath,
  netlistStatus,
  parseVerilogNetlist,
  sdcNetlistPatterns,
} from "../src";
import { fixture } from "./fixtures";

const dir = fixture("2026.1", "constraints");
const read = (f: string) => readFileSync(path.join(dir, f), "utf8");
const nl = parseVerilogNetlist(read("netlist/top.vm"));
const names = netlistNames(nl, "top");

describe("synthesized netlist reader", () => {
  it("reads modules, ports with bus bits, nets and instances", () => {
    expect([...nl.keys()]).toEqual(["sync2", "counter_4s", "top"]);
    const cnt = nl.get("counter_4s")!;
    expect(cnt.ports).toEqual(["en", "clk", "q_c[0]", "q_c[1]", "q_c[2]", "q_c[3]"]);
    expect(cnt.nets).toContain("q_s[3]");
    expect(cnt.instances.map((i) => [i.cell, i.name])).toEqual([
      ["SLE", "q[0]"],
      ["SLE", "q[1]"],
      ["ARI1", "q_cry[0]"],
    ]);
    expect(cnt.instances[0]!.pins).toEqual(["Q", "CLK", "D", "EN"]);
  });

  it("names cells, pins and nets through the hierarchy", () => {
    expect([...names.cells]).toEqual(
      expect.arrayContaining(["u_sync/s1", "u_cnt/q[0]", "u_cnt/q_cry[0]", "clk_ibuf_RNIA1"]),
    );
    // Libero's timing view is flat: module instances are neither cells nor have pins.
    expect(names.cells.has("u_cnt")).toBe(false);
    expect(names.pins.has("u_cnt/q_c[2]")).toBe(false);
    expect(names.pins).toContain("u_sync/s2/CLK");
    // Nets keep their hierarchy, by bit only.
    expect(names.nets).toContain("u_sync/s1_Z");
    expect(names.nets).toContain("u_cnt/q_c[2]");
    expect(names.nets.has("count_c")).toBe(false);
    expect(moduleAt(nl, "top", ["u_cnt"])?.name).toBe("counter_4s");
    expect(moduleAt(nl, "top", ["nope"])).toBeUndefined();
  });

  it("matches SDC patterns: wildcards across levels, literal brackets, inst/PIN only", () => {
    expect(netlistMatches(names, "pins", "u_sync/s1/D")).toBe(true);
    expect(netlistMatches(names, "pins", "u_sync/s1:D")).toBe(false);
    expect(netlistMatches(names, "pins", "*/s1/D")).toBe(true);
    expect(netlistMatches(names, "cells", "u_cnt/q[*]")).toBe(true);
    expect(netlistMatches(names, "cells", "*s1")).toBe(true);
    expect(netlistMatches(names, "cells", "u_cnt/q")).toBe(false);
    expect(netlistMatches(names, "nets", "u_sync/s?_Z")).toBe(true);
    expect(netlistMatches(names, "nets", "u_sync/s1")).toBe(false);
  });

  it("skips behavioural code and reads ANSI headers", () => {
    const m = parseVerilogNetlist(
      `module a (input clk, output reg [1:0] q, input wire d);
         always @(posedge clk) begin q <= {q[0], d}; end
         assign x = d;
         BUF b1 (.A(d), .Y(y)), b2 (.A(y), .Y(z));
       endmodule`,
    ).get("a")!;
    expect(m.ports).toEqual(["clk", "q[0]", "q[1]", "d"]);
    expect(m.instances.map((i) => i.name)).toEqual(["b1", "b2"]);
  });
});

describe("SDC netlist objects (rule netlist-object-not-found)", () => {
  it("finds literal patterns, skipping -of_objects queries (but not the query inside them)", () => {
    const text = read("netlist-object.good.sdc");
    const ps = sdcNetlistPatterns(text);
    expect(ps.map((p) => `${p.kind}:${p.pattern}`)).toEqual([
      "pins:u_sync/s1/D",
      "cells:u_cnt/q[*]",
      "pins:u_sync/s2/D",
      "nets:u_sync/s1_Z",
      "nets:count_c[*]",
      "nets:u_cnt/q_c[1]",
      "cells:*s1",
      "cells:u_cnt/q[0]",
    ]);
    expect(text.slice(ps[0]!.start, ps[0]!.end)).toBe("u_sync/s1/D");
  });

  it.each([
    ["netlist-object.good.sdc", []],
    [
      "netlist-object.bad.sdc",
      ["u_sync/s1:Q", "u_sync/s3/D", "u_cnt/count[*]", "u_sync/s1", "count_c", "u_cnt", "u_cnt/en"],
    ],
  ])("%s", (file, missing) => {
    const text = read(file);
    const issues = checkSdcNetlistObjects(file, text, names);
    expect(issues.map((i) => text.slice(i.start, i.end))).toEqual(missing);
    expect(issues.every((i) => i.rule === "netlist-object-not-found" && i.severity === "warning")).toBe(true);
  });

  it("names the issue by object kind, and suggests inst/PIN for inst:PIN", () => {
    const [i] = checkSdcNetlistObjects("x.sdc", "[get_nets {nope}]", names);
    expect(i!.message).toBe("No net matches nope in the synthesized netlist of top.");
    const [j] = checkSdcNetlistObjects("x.sdc", "[get_pins {u_sync/s1:Q}]", names);
    expect(j!.message).toBe("Libero's SDC check rejects the inst:PIN form: write u_sync/s1/Q.");
  });
});

describe("netlist date", () => {
  it("is stale when an HDL source synthesis read, or a project HDL file, is newer", async () => {
    const d = mkdtempSync(path.join(os.tmpdir(), "nl-"));
    const vm = netlistPath(d, "top");
    expect(vm).toBe(path.join(d, "synthesis", "top.vm"));
    const { mkdirSync } = await import("node:fs");
    mkdirSync(path.dirname(vm));
    const listed = path.join(d, "a.v");
    const other = path.join(d, "b.v");
    writeFileSync(listed, "module a; endmodule\n");
    writeFileSync(other, "module b; endmodule\n");
    writeFileSync(vm, "module top; endmodule\n");
    writeFileSync(
      path.join(d, "synthesis", "project_rtls.txt"),
      `"${listed}"\n"${path.join(d, "gone.v")}"\n`,
    );
    const old = new Date(Date.now() - 60_000);
    utimesSync(listed, old, old);
    utimesSync(other, old, old);
    expect((await netlistStatus(vm, [other]))?.stale).toBe(false);
    utimesSync(listed, new Date(), new Date(Date.now() + 5_000));
    expect(await netlistStatus(vm, [other])).toMatchObject({ stale: true, newer: listed });
    utimesSync(listed, old, old);
    utimesSync(other, new Date(), new Date(Date.now() + 5_000));
    expect(await netlistStatus(vm, [other])).toMatchObject({ stale: true, newer: other });
    expect(await netlistStatus(path.join(d, "none.vm"))).toBeUndefined();
  });
});
