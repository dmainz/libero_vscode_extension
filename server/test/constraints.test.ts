import { copyFileSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { HdlIndex, type DeviceDatabase, type DevicePin, type TclSchema } from "@libero/core";
import { ConstraintDocuments, constraintKind, portBits } from "../src/constraints";
import { TclDocuments } from "../src/tcl/tclDocuments";

// A made-up device, as in core/test/constraints.test.ts.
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
    pin("P10", "GPIO2B1", { bank: "Bank1", ioType: "GPIO" }),
    pin("V1", "VDDI1"),
  ],
  banks: [
    {
      name: "Bank1",
      type: "GPIO",
      singleIoTotal: 3,
      diffPairTotal: 1,
      pins: ["P1", "P2", "P10"],
      ioStandards: ["LVCMOS33", "LVCMOS18", "LVDS25"],
    },
  ],
  pairs: [{ id: "GPIO0B1", p: "P1", n: "P2", bank: "Bank1" }],
  ioStandardsByVcci: { "3.3V": ["LVCMOS33"], "2.5V": ["LVDS25"], "1.8V": ["LVCMOS18"] },
  ioStandardsByVref: {},
  sources: { pinReport: "", bankReport: "" },
  builtAt: "",
};

function setup(open: TextDocument[], projectFiles: Record<string, string> = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "m6-"));
  const top = path.join(dir, "top.v");
  writeFileSync(top, "module top(input clk, input [1:0] d, output q);\nendmodule\n");
  const files = Object.entries(projectFiles).map(([name, text]) => {
    const f = path.join(dir, name);
    writeFileSync(f, text);
    return f;
  });
  const docs = new ConstraintDocuments(
    new HdlIndex(),
    (uri) => open.find((d) => d.uri === uri),
    () => open,
  );
  docs.setContext({
    projectDir: dir,
    pdcFiles: files.filter((f) => f.endsWith(".pdc")),
    sdcFiles: files.filter((f) => f.endsWith(".sdc")),
    device: db,
    ioStdKinds: {
      LVDS25: { single: false, differential: true },
      LVCMOS18: { single: true, differential: false },
    },
    top: { name: "top", files: [top] },
  });
  return { docs, dir };
}

const pdc = (text: string, uri = "file:///w/io.pdc") => TextDocument.create(uri, "pdc", 1, text);
const completionItems = async (docs: ConstraintDocuments, d: TextDocument) => {
  const r = await docs.completions(d, d.getText());
  return Array.isArray(r) ? r : r?.items;
};
const labels = async (docs: ConstraintDocuments, d: TextDocument) =>
  (await completionItems(docs, d))?.map((i) => i.label);

describe("PDC completion", () => {
  it("offers the top level's unassigned ports, bus bits expanded", async () => {
    const d = pdc("set_io -port_name clk -pin_name P1\nset_io -port_name {");
    const { docs } = setup([d]);
    expect(await labels(docs, d)).toEqual(["d[1]", "d[0]", "q"]);
  });

  it("still offers ports another file names without a pin (Libero's generated top.pdc)", async () => {
    const d = pdc("set_io -port_name clk -pin_name P1\nset_io -port_name {");
    const { docs } = setup([d], { "top.pdc": "set_io -port_name {q} -DIRECTION Output\n" });
    expect(await labels(docs, d)).toEqual(["d[1]", "d[0]", "q"]);
  });

  it("offers user I/O pins not yet used anywhere in the project, in pin order", async () => {
    const d = pdc("set_io -port_name a -pin_name ");
    const { docs } = setup([d], { "other.pdc": "set_io -port_name clk -pin_name P1\n" });
    const items = (await docs.completions(d, d.getText()))!;
    expect(items.map((i) => i.label)).toEqual(["P2", "P10"]);
    expect(items[0]!.detail).toBe("Bank1 GPIO");
  });

  it("filters -io_std by bank type and pin polarity, and by bank voltage for outputs only", async () => {
    const one = pdc("set_io -port_name q -pin_name P10 -io_std ");
    expect(await labels(setup([one]).docs, one)).toEqual(["LVCMOS33", "LVCMOS18", "LVDS25"]);
    // Another output already holds the bank at 1.8 V: q (an output of top) must match it.
    const held = "set_io -port_name b -pin_name P1 -io_std LVCMOS18 -DIRECTION OUTPUT\n";
    const out = pdc(held + "set_io -port_name q -pin_name P10 -io_std ");
    expect(await labels(setup([out]).docs, out)).toEqual(["LVCMOS18"]);
    // An input may use another voltage (-DIRECTION, or the module's direction for clk).
    const inp = pdc(held + "set_io -port_name a -pin_name P10 -DIRECTION INPUT -io_std ");
    expect(await labels(setup([inp]).docs, inp)).toEqual(["LVCMOS33", "LVCMOS18", "LVDS25"]);
    const clk = pdc(held + "set_io -port_name clk -pin_name P10 -io_std ");
    expect(await labels(setup([clk]).docs, clk)).toEqual(["LVCMOS33", "LVCMOS18", "LVDS25"]);
    // An input does not hold the bank's voltage.
    const byInput = pdc(
      "set_io -port_name clk -pin_name P1 -io_std LVCMOS18\nset_io -port_name q -pin_name P10 -io_std ",
    );
    expect(await labels(setup([byInput]).docs, byInput)).toEqual(["LVCMOS33", "LVCMOS18", "LVDS25"]);
    // set_iobank decides for an output.
    const fixed = pdc("set_iobank -bank_name Bank1 -vcci 3.3\nset_io -port_name q -pin_name P10 -io_std ");
    expect(await labels(setup([fixed]).docs, fixed)).toEqual(["LVCMOS33"]);
    // No differential standard on an N pin.
    const n = pdc("set_io -port_name a -pin_name P2 -io_std ");
    expect(await labels(setup([n]).docs, n)).toEqual(["LVCMOS33", "LVCMOS18"]);
  });

  it("offers the -DIRECTION values Libero writes, the port's own first", async () => {
    const d = pdc("set_io -port_name q -pin_name P1 -DIRECTION ");
    const items = (await completionItems(setup([d]).docs, d))!;
    expect(items.map((i) => i.label)).toEqual(["OUTPUT", "INPUT", "INOUT"]);
    expect(items[0]!.detail).toBe("q is an output of top");
    const e = pdc("set_io -port_name nothere -DIRECTION ");
    expect(await labels(setup([e]).docs, e)).toEqual(["INPUT", "OUTPUT", "INOUT"]);
  });

  it("offers banks and bank voltages for set_iobank", async () => {
    const b = pdc("set_iobank -bank_name ");
    expect(await labels(setup([b]).docs, b)).toEqual(["Bank1"]);
    const v = pdc("set_iobank -bank_name Bank1 -vcci ");
    expect(await labels(setup([v]).docs, v)).toEqual(["3.3", "2.5", "1.8"]);
  });

  it("leaves other positions to the Tcl completion", async () => {
    const d = pdc("set_io -");
    expect(await setup([d]).docs.completions(d, d.getText())).toBeUndefined();
  });
});

describe("SDC completion", () => {
  it("offers ports in get_ports and clock names in get_clocks", async () => {
    const d = TextDocument.create(
      "file:///w/t.sdc",
      "sdc",
      1,
      "create_clock -name {sysclk} -period 10 [get_ports {",
    );
    const { docs } = setup([d]);
    expect(await labels(docs, d)).toEqual(["clk", "d[1]", "d[0]", "q"]);
    const c = TextDocument.create(
      "file:///w/t.sdc",
      "sdc",
      1,
      "create_clock -name {sysclk} -period 10 [get_ports clk]\nset_clock_uncertainty 0.1 [get_clocks ",
    );
    expect(await labels(setup([c]).docs, c)).toEqual(["sysclk"]);
  });
});

/** A project with the hand-written netlist fixture as its synthesized netlist. */
function withNetlist(
  open: TextDocument[],
  projectFiles: Record<string, string> = {},
  synthesisOnly: string[] = [],
) {
  const { docs, dir } = setup(open, projectFiles);
  const vm = path.join(dir, "synthesis", "top.vm");
  mkdirSync(path.dirname(vm));
  copyFileSync(path.resolve(__dirname, "../../test/fixtures/2026.1/constraints/netlist/top.vm"), vm);
  const hdl = path.join(dir, "top.v");
  const old = new Date(Date.now() - 60_000);
  utimesSync(hdl, old, old);
  docs.setContext({
    projectDir: dir,
    pdcFiles: [],
    sdcFiles: Object.keys(projectFiles).map((f) => path.join(dir, f)),
    top: { name: "top", files: [hdl] },
    netlist: { file: vm, hdlFiles: [hdl] },
    synthesisOnlySdc: synthesisOnly.map((f) => path.join(dir, f)),
  });
  return { docs, dir, hdl };
}
const sdc = (text: string, uri = "file:///w/t.sdc") => TextDocument.create(uri, "sdc", 1, text);

describe("SDC netlist objects", () => {
  it("completes get_cells one hierarchy level at a time", async () => {
    const top = sdc("set_false_path -from [get_cells {");
    const { docs } = withNetlist([top]);
    // Module instances only lead deeper: Libero's timing view has no cell for them.
    expect(await labels(docs, top)).toEqual(["clk_ibuf_RNIA1", "u_sync/", "u_cnt/", "en_async_ibuf"]);
    const deeper = sdc("set_false_path -from [get_cells {u_sync/s1 u_cnt/q");
    const items = (await completionItems(docs, deeper))!;
    expect(items.map((i) => i.label)).toEqual(["u_cnt/q[0]", "u_cnt/q[1]", "u_cnt/q_cry[0]"]);
    // Only the last pattern of the braced list is replaced.
    const edit = items[0]!.textEdit as { range: { start: { character: number } } };
    expect(edit.range.start.character).toBe(deeper.getText().lastIndexOf("u_cnt/q"));
  });

  it("completes primitive pins as inst/PIN, and nets of a level", async () => {
    const { docs } = withNetlist([]);
    expect(await labels(docs, sdc("[get_pins {u_sync/s1/"))).toEqual([
      "u_sync/s1/Q",
      "u_sync/s1/CLK",
      "u_sync/s1/D",
      "u_sync/s1/EN",
    ]);
    expect(await labels(docs, sdc("[get_pins {u_sync/"))).toEqual([
      "u_sync/s1/",
      "u_sync/s2/",
      "u_sync/VCC_Z/",
      "u_sync/GND_Z/",
    ]);
    expect(await labels(docs, sdc("[get_nets {u_sync/s"))).toEqual(["u_sync/s1_Z"]);
    // Hierarchy entries reopen the list; bracketed names are braced in a bare word.
    const items = (await completionItems(docs, sdc("[get_cells u_cnt/")))!;
    expect(items[0]!.textEdit).toMatchObject({ newText: "{u_cnt/q[0]}" });
    const hier = (await completionItems(docs, sdc("[get_cells u")))!.find((i) => i.label === "u_cnt/")!;
    expect(hier.command?.command).toBe("editor.action.triggerSuggest");
  });

  it("warns about patterns the netlist lacks, in project and open SDC files", async () => {
    const open = sdc("set_false_path -to [get_pins {u_sync/s9:D}]\n");
    const { docs } = withNetlist([open], { "timing.sdc": "set_false_path -to [get_cells {nope}]\n" });
    const all = await docs.diagnostics();
    expect(all.get(open.uri)!.map((x) => [x.code, x.source, x.message])).toEqual([
      [
        "netlist-object-not-found",
        "libero netlist",
        "No pin matches u_sync/s9:D in the synthesized netlist of top.",
      ],
    ]);
    const timing = [...all.entries()].find(([u]) => u.endsWith("/timing.sdc"))!;
    expect(timing[1].map((x) => x.code)).toEqual(["netlist-object-not-found"]);
  });

  it("does not check against a stale netlist, and marks its completions", async () => {
    const open = sdc("set_false_path -to [get_pins {u_sync/s9:D}]\n[get_cells {u_s");
    const { docs, hdl } = withNetlist([open]);
    utimesSync(hdl, new Date(), new Date(Date.now() + 5_000));
    expect((await docs.diagnostics()).get(open.uri)).toEqual([]);
    const [item] = (await completionItems(docs, open))!;
    expect(item!.detail).toMatch(/netlist older than the HDL: re-run synthesis/);
  });

  it("leaves synthesis-only SDC files alone (RTL names)", async () => {
    const { docs, dir } = withNetlist([], { "synth.sdc": "set_false_path -to [get_cells {rtl_reg}]\n" }, [
      "synth.sdc",
    ]);
    const all = await docs.diagnostics();
    expect([...all.entries()].find(([u]) => u.endsWith("/synth.sdc"))![1]).toEqual([]);
    const d = sdc("[get_cells {", `file://${path.join(dir, "synth.sdc")}`);
    expect(await docs.completions(d, d.getText())).toBeUndefined();
  });
});

describe("PDC hover and problems", () => {
  it("shows a pin's function, bank, pair and clock roles", () => {
    const d = pdc("set_io -port_name clk -pin_name P1\n");
    const h = setup([d]).docs.hover(d, d.getText().indexOf("P1") + 1);
    const v = h && typeof h.contents === "object" && "value" in h.contents ? h.contents.value : "";
    expect(v).toMatch(/\*\*P1\*\* — Bank1 GPIO, clock input/);
    expect(v).toMatch(/Differential pair GPIO0B1, P side/);
    expect(v).toMatch(/Clock roles: CLKIN_0/);
  });

  it("checks open PDC documents with the project's files, and clears fixed files", async () => {
    const d = pdc("set_io -port_name a -pin_name P10\n");
    const { docs } = setup([d], {
      "u.pdc": "set_io -port_name b -pin_name P10\n",
      "c.sdc": "create_clock -period 1 [get_ports a]\n",
    });
    const all = await docs.diagnostics();
    const mine = all.get(d.uri)!;
    expect(mine.map((x) => x.code).sort()).toEqual(["clock-pin", "duplicate-pin"]);
    const other = [...all.entries()].find(([u]) => u.endsWith("/u.pdc"))!;
    expect(other[1].map((x) => x.code)).toEqual(["duplicate-pin"]);
  });
});

describe("-DIRECTION problems", () => {
  it("are reported without a device database", async () => {
    const d = pdc("set_io -port_name clk -DIRECTION OUTPUT\nset_io -port_name q -DIRECTION OUPUT\n");
    const { docs, dir } = setup([d]);
    docs.setContext({ pdcFiles: [], sdcFiles: [], top: { name: "top", files: [path.join(dir, "top.v")] } });
    const codes = (await docs.diagnostics()).get(d.uri)!.map((x) => x.code);
    expect(codes).toEqual(["direction-mismatch", "direction-value"]);
  });
});

describe("PDC and SDC files in the Tcl handler", () => {
  const schema: TclSchema = {
    format: 2,
    liberoVersion: "v1",
    family: "FamilyX",
    sources: { dump: true, help: true },
    dialects: {
      project: { run_tool: { name: "run_tool", flags: [] } },
      pdc: {
        set_io: {
          name: "set_io",
          flags: [
            { name: "port_name", required: true, repeat: "once", takesValue: true },
            { name: "io_std", required: false, repeat: "once", takesValue: true },
            { name: "DIRECTION", required: false, repeat: "once", takesValue: true },
          ],
        },
      },
      smarttime: {
        create_clock: {
          name: "create_clock",
          flags: [{ name: "period", required: true, repeat: "once", takesValue: true }],
        },
      },
    },
  };
  const tcl = new TclDocuments();
  tcl.setSchema(schema, "/p");

  it("picks the dialect by extension; SDC uses SmartTime's commands", () => {
    expect(constraintKind({ uri: "file:///a/x.PDC", languageId: "plaintext" })).toBe("pdc");
    expect(tcl.dialectOf(pdc("run_tool -name X\n")).dialect).toBe("pdc");
    const sdc = TextDocument.create("file:///w/t.sdc", "sdc", 1, "create_clock -perod 1\n");
    expect(tcl.diagnostics(sdc).map((x) => x.message)).toEqual([
      "'create_clock' has no flag -perod. Did you mean -period?",
    ]);
  });

  it("matches PDC flags in any case, and flags real misspellings as warnings", () => {
    const ok = pdc("set_io -port_name a -IO_STD LVCMOS18 -direction INPUT\n");
    expect(tcl.diagnostics(ok)).toEqual([]);
    const bad = pdc("set_io -port_name a -io_sdt LVCMOS18\n");
    expect(tcl.diagnostics(bad).map((x) => [x.severity, x.message])).toEqual([
      [2, "'set_io' has no flag -io_sdt. Did you mean -io_std?"],
    ]);
  });

  it("leaves Libero's generated constraint files alone", () => {
    const gen = pdc("set_io -port_name a -io_sdt X\n", "file:///p/designer/top/top.pdc");
    expect(tcl.diagnostics(gen)).toEqual([]);
  });

  it("expands Verilog and VHDL bus ports to bits", () => {
    expect(portBits({ name: "d", direction: "input", type: "[1:0]" })).toEqual(["d[1]", "d[0]"]);
    expect(portBits({ name: "e", direction: "input", type: "std_logic_vector(0 to 1)" })).toEqual([
      "e[0]",
      "e[1]",
    ]);
    expect(portBits({ name: "c", direction: "input", type: "" })).toEqual(["c"]);
  });
});
