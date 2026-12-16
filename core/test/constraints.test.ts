import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkConstraints,
  checkDirections,
  drivesPin,
  exampleFlags,
  parseIoStdKinds,
  readCommandPages,
  readPdc,
  sdcClockPorts,
  splitCommandHeadings,
  type ConstraintRule,
  type DeviceDatabase,
  type DevicePin,
  type IoStdKinds,
} from "../src";
import { fixture } from "./fixtures";

// A made-up device: Bank1 (GPIO) has two pairs (P1/P2 with a clock input on P1, P3/P4) and an
// unpaired pin P5; V1 is a supply pin. No real device data (plan rule).
const pin = (p: string, fn: string, extra: Partial<DevicePin> = {}): DevicePin => ({
  pin: p,
  function: fn,
  clockRoles: [],
  dqs: false,
  ...extra,
});
const db: DeviceDatabase = {
  schema: 1,
  key: { liberoVersion: "v1", family: "FamilyX", die: "DIE1", package: "PKG1" },
  reportDevice: { family: "FamilyX", die: "DIE1", package: "PKG1" },
  pins: [
    pin("P1", "GPIO0PB1/CLKIN_0", {
      bank: "Bank1",
      ioType: "GPIO",
      pair: "GPIO0B1",
      polarity: "P",
      clockRoles: ["CLKIN_0"],
    }),
    pin("P2", "GPIO0NB1", { bank: "Bank1", ioType: "GPIO", pair: "GPIO0B1", polarity: "N" }),
    pin("P3", "GPIO1PB1", { bank: "Bank1", ioType: "GPIO", pair: "GPIO1B1", polarity: "P" }),
    pin("P4", "GPIO1NB1", { bank: "Bank1", ioType: "GPIO", pair: "GPIO1B1", polarity: "N" }),
    pin("P5", "GPIO2B1", { bank: "Bank1", ioType: "GPIO" }),
    pin("V1", "VDDI1"),
  ],
  banks: [
    {
      name: "Bank1",
      type: "GPIO",
      singleIoTotal: 5,
      diffPairTotal: 2,
      pins: ["P1", "P2", "P3", "P4", "P5"],
      ioStandards: ["LVCMOS33", "LVCMOS25", "LVCMOS18", "LVDS25"],
    },
  ],
  pairs: [
    { id: "GPIO0B1", p: "P1", n: "P2", bank: "Bank1" },
    { id: "GPIO1B1", p: "P3", n: "P4", bank: "Bank1" },
  ],
  ioStandardsByVcci: { "3.3V": ["LVCMOS33"], "2.5V": ["LVCMOS25", "LVDS25"], "1.8V": ["LVCMOS18"] },
  ioStandardsByVref: {},
  sources: { pinReport: "", bankReport: "" },
  builtAt: "",
};
const kinds: IoStdKinds = {
  LVCMOS33: { single: true, differential: false },
  LVCMOS25: { single: true, differential: false },
  LVCMOS18: { single: true, differential: false },
  LVDS25: { single: false, differential: true },
};

const dir = (...p: string[]) => fixture("2026.1", "constraints", ...p);
const sdc = dir("clock.sdc");
const clocks = new Map([...sdcClockPorts(readFileSync(sdc, "utf8"))].map((p) => [p, sdc]));

// Directions of the owner's top module (project0: port1-3 and clk in, port4 out); port3 is made an
// output here so the HDL-direction fixture has two outputs.
const portDirections = new Map([
  ["clk", "input"],
  ["port1", "input"],
  ["port2", "input"],
  ["port3", "output"],
  ["port4", "output"],
]);

function rulesFor(name: string): ConstraintRule[] {
  const f = dir(name);
  const pdc = readPdc(f, readFileSync(f, "utf8"));
  return checkConstraints({ pdc: [pdc], db, ioStdKinds: kinds, clockPorts: clocks, portDirections }).map(
    (i) => i.rule,
  );
}

describe("PDC validation rules (plan M6): a fixture that triggers each, and one that does not", () => {
  const cases: Array<[ConstraintRule, string, string]> = [
    ["duplicate-pin", "duplicate-pin.bad.pdc", "duplicate-pin.good.pdc"],
    ["pin-not-in-package", "pin-not-in-package.bad.pdc", "pin-not-in-package.good.pdc"],
    ["vcci-conflict", "vcci-conflict.bad.pdc", "vcci-conflict.good.pdc"],
    ["vcci-conflict", "vcci-conflict-iobank.bad.pdc", "vcci-conflict.good.pdc"],
    ["vcci-conflict", "vcci-conflict-hdl.bad.pdc", "vcci-mixed-inputs.good.pdc"],
    ["diff-no-pair", "diff-no-pair.bad.pdc", "diff-pair.good.pdc"],
    ["diff-n-pin", "diff-n-pin.bad.pdc", "diff-pair.good.pdc"],
    ["diff-partner-used", "diff-partner-used.bad.pdc", "diff-pair.good.pdc"],
    ["clock-pin", "clock-pin.bad.pdc", "clock-pin.good.pdc"],
    ["direction-value", "direction-value.bad.pdc", "direction.good.pdc"],
    ["direction-mismatch", "direction-mismatch.bad.pdc", "direction.good.pdc"],
  ];
  it.each(cases)("%s: %s triggers it, %s does not", (rule, bad, good) => {
    expect(rulesFor(bad)).toContain(rule);
    expect(rulesFor(bad).every((r) => r === rule)).toBe(true);
    expect(rulesFor(good)).toEqual([]);
  });

  it("leaves inputs out of the bank-voltage rule, and names the outputs that conflict", () => {
    const f = dir("vcci-conflict.bad.pdc");
    const issues = checkConstraints({ pdc: [readPdc(f, readFileSync(f, "utf8"))], db });
    expect(issues.map((i) => i.message)).toEqual([
      "LVCMOS18 output needs VCCI 1.8V, but output port3 (LVCMOS33) in the same bank (Bank1) needs 3.3V.",
    ]);
    // Without -DIRECTION or the module's directions, nothing is assumed.
    const unknown = readPdc(
      "/p/x.pdc",
      "set_io -port_name a -pin_name P3 -io_std LVCMOS33\nset_io -port_name b -pin_name P5 -io_std LVCMOS18\n",
    );
    expect(checkConstraints({ pdc: [unknown], db })).toEqual([]);
  });

  it("explains -DIRECTION problems: a value Libero never writes, and one the port cannot have", () => {
    const pdc = readPdc(
      "/p/d.pdc",
      [
        "set_io -port_name port3 -pin_name P3 -DIRECTION OUTPT",
        "set_io -port_name port4 -pin_name P5 -DIRECTION sideways",
        "set_io -port_name port1 -pin_name P1 -DIRECTION Output",
        "set_io -port_name bidi -pin_name P2 -DIRECTION OUTPUT",
        "set_io -port_name bidi2 -pin_name P10 -DIRECTION INPUT",
        "",
      ].join("\n"),
    );
    const dirs = new Map([...portDirections, ["bidi", "inout"], ["bidi2", "inout"]]);
    expect(checkDirections([pdc], dirs, "top").map((i) => i.message)).toEqual([
      "-DIRECTION OUTPT is not INPUT, OUTPUT or INOUT (did you mean OUTPUT?). Libero does not check it.",
      "-DIRECTION sideways is not INPUT, OUTPUT or INOUT. Libero does not check it.",
      "-DIRECTION Output, but port1 is an input of top. Libero uses the design's direction and ignores this one.",
    ]);
    // An HDL inout may come out OUTPUT (only driven) or INPUT (only read): no complaint.
  });

  it("takes a port's direction from the root module over -DIRECTION, which Libero ignores", () => {
    const at = (line: string) => readPdc("/p/x.pdc", line).io[0]!;
    // HDL input, PDC says OUTPUT: not driving.
    expect(drivesPin(at("set_io -port_name port1 -DIRECTION OUTPUT"), portDirections)).toBe(false);
    // HDL output, PDC says INPUT: driving.
    expect(drivesPin(at("set_io -port_name port3 -DIRECTION INPUT"), portDirections)).toBe(true);
    // HDL inout narrowed by a valid -DIRECTION; unknown port: -DIRECTION stands in.
    const inout = new Map([["io", "inout"]]);
    expect(drivesPin(at("set_io -port_name io -DIRECTION INPUT"), inout)).toBe(false);
    expect(drivesPin(at("set_io -port_name io"), inout)).toBe(true);
    expect(drivesPin(at("set_io -port_name other -DIRECTION OUTPUT"), inout)).toBe(true);
    expect(drivesPin(at("set_io -port_name other -DIRECTION OUTPT"), inout)).toBe(false);
  });

  it("reports a duplicate on both commands, with where the other one is", () => {
    const f = dir("duplicate-pin.bad.pdc");
    const text = readFileSync(f, "utf8");
    const issues = checkConstraints({ pdc: [readPdc(f, text)], db });
    expect(issues.map((i) => i.message)).toEqual([
      "Pin P3 is also assigned to port port2 (duplicate-pin.bad.pdc:4).",
      "Pin P3 is also assigned to port port1 (duplicate-pin.bad.pdc:3).",
    ]);
    // The range covers the pin name.
    expect(text.slice(issues[0]!.start, issues[0]!.end)).toBe("P3");
  });

  it("finds duplicates across files", () => {
    const a = readPdc("/p/io/a.pdc", "set_io -port_name x -pin_name {P3}\n");
    const b = readPdc("/p/io/b.pdc", "set_io -port_name y -pin_name P3\n");
    const issues = checkConstraints({ pdc: [a, b], db });
    expect(issues.map((i) => `${i.file} ${i.message}`)).toEqual([
      "/p/io/a.pdc Pin P3 is also assigned to port y (b.pdc:1).",
      "/p/io/b.pdc Pin P3 is also assigned to port x (a.pdc:1).",
    ]);
  });

  it("keeps M3's checks: supply pins, bank types and unknown banks", () => {
    const m = readPdc(
      "/p/x.pdc",
      "set_io -port_name a -pin_name V1\nset_io -port_name b -pin_name P5 -io_std LVDS18\nset_iobank -bank_name Bank9 -vcci 1.8\n",
    );
    expect(checkConstraints({ pdc: [m], db }).map((i) => i.rule)).toEqual([
      "not-user-io",
      "iostd-bank-type",
      "bank-not-found",
    ]);
  });
});

describe("PDC and SDC reading", () => {
  it("reads set_io in the owner's style: continuations, upper-case flags, braces", () => {
    const m = readPdc("/p/u.pdc", "set_io -port_name {port1}  \\\n\t-pin_name A2 \\\n\t-DIRECTION Input\n");
    expect(m.io).toHaveLength(1);
    expect(m.io[0]!.port.value).toBe("port1");
    expect(m.io[0]!.pin!.value).toBe("A2");
    expect(m.io[0]!.line).toBe(1);
  });

  it("finds the ports create_clock names, skipping wildcards", () => {
    expect([
      ...sdcClockPorts(
        "create_clock -name {a} -period 5 [get_ports {clk ref}]\ncreate_clock -period 5 [get_ports d*]\n",
      ),
    ]).toEqual(["clk", "ref"]);
  });
});

// Synthetic pages in the layout of the installed help's PDC chapter (no help text copied).
const nav = (n: string, t: string) => `<a href="x.html"><ph class="x">${n}</ph> ${t}</a>`;
const pdcPage = (title: string, body: string) =>
  `<html><head><title>${title}</title></head><body><nav>${nav("10.1", "PDC Commands for PolarFire")}</nav><main>${body}</main></body></html>`;

describe("PDC commands from the help", () => {
  const pages = [
    { title: "10.1 Introduction", html: pdcPage("10.1 Introduction", "") },
    {
      title: "10.1.3.3 set_io",
      html: pdcPage(
        "10.1.3.3 set_io",
        "<pre>set_io -port_name &lt;name&gt; [-pin_name &lt;pin&gt;] [-fixed &lt;true|false&gt;]</pre>",
      ),
    },
    {
      title: "10.1.5 Floorplanning FDC Commands",
      html: pdcPage(
        "10.1.5 Floorplanning FDC Commands",
        "<h2>10.1.5.1 define_region</h2><pre>define_region -region_name &lt;n&gt; -type &lt;inclusive|exclusive|empty&gt;</pre>" +
          "<h3>Examples</h3><pre>define_region -region_name r -type empty</pre>" +
          "<h2>10.1.5.2 move_region</h2><pre>move_region -region_name &lt;n&gt; -x1 &lt;integer&gt;</pre>",
      ),
    },
    {
      title: "10.1.1 PDC Syntax Conventions",
      html: pdcPage(
        "10.1.1 PDC Syntax Conventions",
        "<pre>set_io -port_name A \\\n-pin_name B \\\n-DIRECTION INPUT\nset_ioff -port_name C _ -OUT_REG_ 1</pre>",
      ),
    },
  ];

  it("reads the section from navigation, shared pages by heading, and values in the syntax", () => {
    const h = readCommandPages(pages);
    expect(Object.keys(h.dialects.pdc ?? {}).sort()).toEqual(["define_region", "move_region", "set_io"]);
    const region = h.dialects.pdc!.define_region!;
    expect(region.flags.find((f) => f.name === "type")!.values).toEqual(["inclusive", "exclusive", "empty"]);
    const io = h.dialects.pdc!.set_io!;
    expect(io.flags.find((f) => f.name === "fixed")!.values).toEqual(["true", "false"]);
    // Flags only the section's examples use are known, optional.
    expect(io.flags.find((f) => f.name === "DIRECTION")).toMatchObject({ required: false, takesValue: true });
  });

  it("splits a shared page at lower-case command headings only", () => {
    expect(splitCommandHeadings(pages[2]!.html, "10.1.5").map((c) => c.name)).toEqual([
      "define_region",
      "move_region",
    ]);
  });

  it("collects example flags, ignoring typos with a trailing underscore", () => {
    expect(exampleFlags(pages[3]!.html, "set_io")).toEqual(["port_name", "pin_name", "DIRECTION"]);
    expect(exampleFlags(pages[3]!.html, "set_ioff")).toEqual(["port_name"]);
  });

  it("reads single-ended and differential use from the -io_std table", () => {
    const html =
      "<table><tr><th>-io_std Value</th><th>I/O Standard</th></tr><tr><th></th><th>Single</th><th>Differential</th></tr>" +
      "<tr><td>LVCMOS18</td><td>YES</td><td>NO</td></tr><tr><td>LVDS25</td><td>NO</td><td>YES</td></tr></table>";
    expect(parseIoStdKinds(html)).toEqual({
      LVCMOS18: { single: true, differential: false },
      LVDS25: { single: false, differential: true },
    });
    expect(parseIoStdKinds("<table><tr><th>Other</th></tr></table>")).toBeUndefined();
  });
});
