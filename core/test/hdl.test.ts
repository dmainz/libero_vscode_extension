import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  findMacroLibrary,
  HdlIndex,
  instantiationSnippet,
  macroLibraryName,
  parseLocationMap,
  parseVerilogModules,
  parseVhdlDeclarations,
  portSummary,
  stubFile,
  verilogStub,
  vhdlStub,
} from "../src";

// Hand-written declarations in the styles of Libero's macro library and SmartDesign output.
// Not copied from Microchip files.
const MACRO_STYLE_V = `
// Clock macros
module BUFX(Y,A) /* synthesis syn_black_box syn_lib_cell=1 */;
 input A;
 output Y;
endmodule

module LUTX(Y, A, B) /* synthesis syn_black_box */;
 parameter INIT = 4'h0;
 input A, B;
 output Y;
endmodule

module MEMX(
    // Inputs
    R_ADDR, W_DATA,
    // Outputs
    R_DATA,
    PAD
);
input  [5:0]  R_ADDR;
input  [11:0] W_DATA;
output [11:0] R_DATA;
inout PAD;
parameter [1:0] MODE = 2'b01, WIDTH = {2{1'b0}};
endmodule
`;

const ANSI_V = `
module ansi #(parameter int W = 8, parameter D = 2) (
  input  wire [W-1:0] a, b,
  output reg  y,
  inout       io
);
  localparam L = 3;
endmodule
`;

const MACRO_STYLE_VHD = `
library IEEE;
use IEEE.STD_LOGIC_1164.all;
package COMPONENTS is
attribute syn_black_box : boolean;
COMPONENT LUTX
  generic(
     INIT : std_logic_vector := x"0"
  );
  port(
     A : in    STD_LOGIC;
     B : in    STD_LOGIC;
     Y : out   STD_LOGIC
  );
END COMPONENT;
attribute xc_map of LUTX: component is "lut";

COMPONENT BUFX
  port(
     A : in    STD_LOGIC;
     Y : out   STD_LOGIC
  );
END COMPONENT;
end COMPONENTS;
`;

const ENTITY_VHD = `
entity blk is
  generic (N : integer := 4);   -- width
  port (
    clk, rst : in  std_logic;
    q        : out std_logic_vector(N-1 downto 0)
  );
end entity blk;
architecture rtl of blk is
begin
  u0 : entity work.other port map (a => clk);
end architecture;
`;

describe("Verilog declarations", () => {
  it("reads macro-style (non-ANSI) modules with parameters, vectors and inout", () => {
    const mods = parseVerilogModules(MACRO_STYLE_V, "m.v");
    expect(mods.map((m) => m.name)).toEqual(["BUFX", "LUTX", "MEMX"]);
    expect(mods[0]!.ports).toEqual([
      { name: "Y", direction: "output", type: "" },
      { name: "A", direction: "input", type: "" },
    ]);
    expect(mods[0]!.line).toBe(3);
    expect(mods[1]!.params).toEqual([{ name: "INIT", value: "4'h0", type: "" }]);
    expect(mods[1]!.ports.map((p) => p.name)).toEqual(["Y", "A", "B"]);
    const mem = mods[2]!;
    expect(mem.ports).toEqual([
      { name: "R_ADDR", direction: "input", type: "[5:0]" },
      { name: "W_DATA", direction: "input", type: "[11:0]" },
      { name: "R_DATA", direction: "output", type: "[11:0]" },
      { name: "PAD", direction: "inout", type: "" },
    ]);
    expect(mem.params).toEqual([
      { name: "MODE", value: "2'b01", type: "" },
      { name: "WIDTH", value: "{2{1'b0}}", type: "" },
    ]);
  });

  it("reads ANSI headers, carrying direction and range forward, and skips localparams", () => {
    const [m] = parseVerilogModules(ANSI_V);
    expect(m!.params).toEqual([
      { name: "W", value: "8", type: "" },
      { name: "D", value: "2", type: "" },
    ]);
    expect(m!.ports).toEqual([
      { name: "a", direction: "input", type: "[W-1:0]" },
      { name: "b", direction: "input", type: "[W-1:0]" },
      { name: "y", direction: "output", type: "" },
      { name: "io", direction: "inout", type: "" },
    ]);
  });

  it("ignores modules mentioned in comments", () => {
    expect(parseVerilogModules("// module fake(a);\n/* module also(b); */\n")).toEqual([]);
  });
});

describe("VHDL declarations", () => {
  it("reads package components and is not fooled by attribute specifications", () => {
    const mods = parseVhdlDeclarations(MACRO_STYLE_VHD);
    expect(mods.map((m) => m.name)).toEqual(["LUTX", "BUFX"]);
    expect(mods[0]!.params).toEqual([{ name: "INIT", type: "std_logic_vector", value: 'x"0"' }]);
    expect(mods[0]!.ports.map((p) => `${p.name}:${p.direction}`)).toEqual(["A:input", "B:input", "Y:output"]);
  });

  it("reads an entity with grouped port names and skips entity instantiations", () => {
    const mods = parseVhdlDeclarations(ENTITY_VHD);
    expect(mods.map((m) => m.name)).toEqual(["blk"]);
    expect(mods[0]!.params).toEqual([{ name: "N", type: "integer", value: "4" }]);
    expect(mods[0]!.ports).toEqual([
      { name: "clk", direction: "input", type: "std_logic" },
      { name: "rst", direction: "input", type: "std_logic" },
      { name: "q", direction: "output", type: "std_logic_vector(N-1 downto 0)" },
    ]);
  });
});

describe("instantiation templates", () => {
  const [, lut, mem] = parseVerilogModules(MACRO_STYLE_V);

  it("Verilog: named ports and parameters with tab stops, instance name first", () => {
    expect(instantiationSnippet(lut!, "verilog")).toBe(
      [
        "LUTX #(",
        "    .INIT(${2:4'h0})",
        ") ${1:LUTX_0} (",
        "    .Y(${3}),",
        "    .A(${4}),",
        "    .B(${5})",
        ");",
      ].join("\n"),
    );
  });

  it("VHDL: component and entity styles", () => {
    const [blk] = parseVhdlDeclarations(ENTITY_VHD);
    expect(instantiationSnippet(blk!, "vhdl", "entity")).toBe(
      [
        "${1:blk_0} : entity work.blk",
        "    generic map (",
        "        N => ${2:4}",
        "    )",
        "    port map (",
        "        clk => ${3},",
        "        rst => ${4},",
        "        q => ${5}",
        "    );",
      ].join("\n"),
    );
    const [, buf] = parseVhdlDeclarations(MACRO_STYLE_VHD);
    expect(instantiationSnippet(buf!, "vhdl")).toMatch(/^\$\{1:BUFX_0\} : BUFX\n {4}port map \(/);
  });

  it("escapes snippet syntax in default values", () => {
    const mod = { ...lut!, params: [{ name: "P", value: "{$x}", type: "" }] };
    expect(instantiationSnippet(mod, "verilog")).toContain(".P(${2:{\\$x\\}})");
  });

  it("summarises ports and writes ports-and-parameters stubs in either language", () => {
    expect(portSummary(mem!)).toBe("R_ADDR, W_DATA → R_DATA ↔ PAD");
    expect(verilogStub(lut!)).toBe(
      "module LUTX #(\n  parameter INIT = 4'h0\n) (\n  output Y,\n  input A,\n  input B\n);\nendmodule\n",
    );
    expect(vhdlStub(mem!)).toContain("R_ADDR : in std_logic_vector(5 downto 0)");
    const [blk] = parseVhdlDeclarations(ENTITY_VHD);
    expect(verilogStub(blk!)).toContain("output [N-1:0] q");
    const pkg = stubFile([lut!, mem!], "vhdl", "generated");
    expect(pkg).toMatch(/^-- generated\n/);
    expect(pkg).toContain("package components is");
    expect(pkg).toContain("  component LUTX\n    generic (\n      INIT : integer := 4'h0\n    );");
    expect(pkg).toContain("      R_DATA : out std_logic_vector(11 downto 0)");
    expect(pkg).toMatch(/end package components;\n$/);
    // Read back by the VHDL parser: same units and ports.
    const back = parseVhdlDeclarations(pkg);
    expect(back.map((m) => m.name)).toEqual(["LUTX", "MEMX"]);
    expect(back[1]!.ports.map((p) => p.name)).toEqual(mem!.ports.map((p) => p.name));
  });
});

describe("macro library lookup", () => {
  it("maps families to Synplify library names", () => {
    expect(macroLibraryName("PolarFireSoC")).toBe("PolarFire");
    expect(macroLibraryName("PolarFire")).toBe("PolarFire");
    expect(macroLibraryName("SmartFusion2")).toBe("smartfusion2");
    expect(macroLibraryName("ProASIC3")).toBeUndefined();
  });

  it("reads library lines of a location map", () => {
    const map = parseLocationMap(
      "library ieee @ $LIB/x/ieee.vhd;\npackage PolarFire.components @ $LIB/generic/acg5.vhd;\nlibrary PolarFire @ $LIB/generic/acg5.vhd;\n",
    );
    expect(map.get("polarfire")).toBe("$LIB/generic/acg5.vhd");
    expect(map.size).toBe(2);
  });

  it("finds both language files through the install's location map", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "hdl-lib-"));
    const lib = path.join(root, "Libero_SoC", "Synplify_Pro", "lib");
    mkdirSync(path.join(lib, "vhd"), { recursive: true });
    mkdirSync(path.join(lib, "generic"));
    writeFileSync(path.join(lib, "vhd", "location.map"), "library PolarFire @ $LIB/generic/fam.vhd;\n");
    writeFileSync(path.join(lib, "generic", "fam.vhd"), MACRO_STYLE_VHD);
    writeFileSync(path.join(lib, "generic", "fam.v"), MACRO_STYLE_V);
    const found = await findMacroLibrary(root, "PolarFireSoC");
    expect(found).toEqual({
      family: "PolarFireSoC",
      library: "PolarFire",
      vhdlFile: path.join(lib, "generic", "fam.vhd"),
      verilogFile: path.join(lib, "generic", "fam.v"),
    });
    expect(await findMacroLibrary(root, "RTG4")).toBeUndefined();
  });
});

describe("HDL index", () => {
  it("serves components before macros and re-reads a regenerated component", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hdl-index-"));
    const macros = path.join(dir, "macros.v");
    const comp = path.join(dir, "CCC0.v");
    writeFileSync(macros, MACRO_STYLE_V + "\nmodule CCC0(Q); output Q; endmodule\n");
    writeFileSync(comp, "module CCC0(\n  REF_CLK,\n  OUT0\n);\ninput REF_CLK;\noutput OUT0;\nendmodule\n");
    const index = new HdlIndex();
    index.setContext({
      family: "PolarFireSoC",
      macroFiles: { verilog: macros },
      components: [{ name: "CCC0", files: [path.join(dir, "CCC0.vhd"), comp] }],
    });
    const units = await index.units("verilog");
    expect(units.map((u) => `${u.kind}:${u.module.name}`)).toEqual([
      "component:CCC0",
      "macro:BUFX",
      "macro:LUTX",
      "macro:MEMX",
    ]);
    expect(units[0]!.module.ports.map((p) => p.name)).toEqual(["REF_CLK", "OUT0"]);

    // Regenerated with a new port: picked up on the next request (mtime changed).
    writeFileSync(comp, "module CCC0(REF_CLK, OUT0, LOCK);\ninput REF_CLK;\noutput OUT0, LOCK;\nendmodule\n");
    const later = new Date(Date.now() + 5000);
    utimesSync(comp, later, later);
    const [again] = await index.components();
    expect(again!.ports.map((p) => p.name)).toEqual(["REF_CLK", "OUT0", "LOCK"]);
  });

  it("leaves out macros for a language another server completes, but keeps components", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hdl-index-"));
    const macros = path.join(dir, "macros.v");
    const comp = path.join(dir, "CCC0.v");
    writeFileSync(macros, MACRO_STYLE_V);
    writeFileSync(comp, "module CCC0(Q); output Q; endmodule\n");
    const index = new HdlIndex();
    index.setContext({
      family: "PolarFireSoC",
      macroFiles: { verilog: macros },
      components: [{ name: "CCC0", files: [comp] }],
      macrosCompletedElsewhere: ["verilog"],
    });
    expect((await index.units("verilog")).map((u) => u.module.name)).toEqual(["CCC0"]);
    expect((await index.units("vhdl")).map((u) => u.module.name)).toEqual(["CCC0", "BUFX", "LUTX", "MEMX"]);
  });

  it("falls back to the other language's macro file and tolerates missing files", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hdl-index-"));
    const vhd = path.join(dir, "m.vhd");
    writeFileSync(vhd, MACRO_STYLE_VHD);
    const index = new HdlIndex();
    index.setContext({
      family: "PolarFire",
      macroFiles: { vhdl: vhd },
      components: [{ name: "gone", files: [path.join(dir, "gone.v")] }],
    });
    expect((await index.macros("verilog")).map((m) => m.name)).toEqual(["LUTX", "BUFX"]);
    expect(await index.components()).toEqual([]);
  });
});
