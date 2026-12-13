import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { CompletionItemKind, InsertTextFormat, type TextEdit } from "vscode-languageserver";
import { describe, expect, it } from "vitest";
import { HdlIndex } from "@libero/core";
import { documentLanguage, hdlCompletions, instantiationSite } from "../src/hdlCompletion";

// Hand-written declarations (not copied from Microchip files).
function index(): HdlIndex {
  const dir = mkdtempSync(path.join(tmpdir(), "hdl-srv-"));
  const macros = path.join(dir, "macros.v");
  writeFileSync(macros, "module BUFX(Y, A);\n input A;\n output Y;\nendmodule\n");
  const comp = path.join(dir, "CCC0.v");
  writeFileSync(comp, "module CCC0(REF_CLK, OUT0);\ninput REF_CLK;\noutput OUT0;\nendmodule\n");
  const idx = new HdlIndex();
  idx.setContext({
    family: "PolarFireSoC",
    macroLibrary: "PolarFire",
    macroFiles: { verilog: macros },
    components: [{ name: "CCC0", files: [comp] }],
  });
  return idx;
}

describe("HDL completion", () => {
  it("picks the language from the language id or the file extension", () => {
    expect(documentLanguage("systemverilog", "file:///a/x.txt")).toBe("verilog");
    expect(documentLanguage("plaintext", "file:///a/top.v")).toBe("verilog");
    expect(documentLanguage("plaintext", "file:///a/top.vhd")).toBe("vhdl");
    expect(documentLanguage("plaintext", "file:///a/top.c")).toBeUndefined();
  });

  it("offers instantiations only where one can start", () => {
    expect(instantiationSite("    CLK", "verilog")).toEqual({ start: 4 });
    expect(instantiationSite("  ", "verilog")).toEqual({ start: 2 });
    expect(instantiationSite("  assign y = CL", "verilog")).toBeUndefined();
    expect(instantiationSite("  u1 : CL", "vhdl")).toEqual({ start: 2, label: "u1" });
    expect(instantiationSite("  u1 : CL", "verilog")).toBeUndefined();
  });

  it("returns components first, then macros, as snippets replacing the typed prefix", async () => {
    const items = await hdlCompletions(index(), "verilog", "  BU", { line: 7, character: 4 });
    expect(items.map((i) => i.label)).toEqual(["CCC0", "BUFX"]);
    const [comp, macro] = items;
    expect(comp!.kind).toBe(CompletionItemKind.Module);
    expect(comp!.detail).toBe("Project component: REF_CLK → OUT0");
    expect(macro!.detail).toBe("PolarFireSoC macro: A → Y");
    expect(macro!.insertTextFormat).toBe(InsertTextFormat.Snippet);
    const edit = macro!.textEdit as TextEdit;
    expect(edit.range).toEqual({ start: { line: 7, character: 2 }, end: { line: 7, character: 4 } });
    expect(edit.newText).toBe("BUFX ${1:BUFX_0} (\n    .Y(${2}),\n    .A(${3})\n);");
    expect(comp!.sortText! < macro!.sortText!).toBe(true);
  });

  it("keeps a VHDL label and uses entity instantiation for components", async () => {
    const items = await hdlCompletions(index(), "vhdl", "  pll : CC", { line: 0, character: 10 });
    const comp = items.find((i) => i.label === "CCC0")!;
    expect((comp.textEdit as TextEdit).newText).toMatch(/^\$\{1:pll\} : entity work\.CCC0\n/);
    expect(comp.filterText).toBe("pll : CCC0");
    const macro = items.find((i) => i.label === "BUFX")!;
    expect(macro.detail).toBe("PolarFireSoC macro (library PolarFire): A → Y");
  });

  it("offers nothing mid-expression", async () => {
    expect(await hdlCompletions(index(), "verilog", "assign y = BU", { line: 0, character: 13 })).toEqual([]);
  });
});
