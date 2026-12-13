import { promises as fs } from "node:fs";
import * as path from "node:path";
import type { Component } from "../project/model";
import type { HdlModule } from "./model";
import { parseVerilogModules } from "./verilog";
import { parseVhdlDeclarations } from "./vhdl";

/** Synplify's library folder in a Libero install. */
export function synplifyLibDir(installRoot: string): string {
  return path.join(installRoot, "Libero_SoC", "Synplify_Pro", "lib");
}

/**
 * The VHDL library each family's macros live in. Synplify's `vhd/location.map` maps these names
 * to files; PolarFire SoC shares PolarFire's library (Synplify reads acg5.v for both).
 */
const FAMILY_LIBRARY: Record<string, string> = {
  polarfire: "PolarFire",
  polarfiresoc: "PolarFire",
  smartfusion2: "smartfusion2",
  igloo2: "igloo2",
  rtg4: "rtg4",
};

export function macroLibraryName(family: string): string | undefined {
  return FAMILY_LIBRARY[family.toLowerCase().replace(/[\s_-]/g, "")];
}

/** `library NAME @ $LIB/generic/file.vhd;` lines of a location.map. */
export function parseLocationMap(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/^\s*library\s+(\S+)\s*@\s*([^;\s]+)\s*;/gim)) {
    out.set(m[1]!.toLowerCase(), m[2]!);
  }
  return out;
}

export interface MacroLibrary {
  family: string;
  /** VHDL library name, used in `library X; use X.components.all;`. */
  library: string;
  verilogFile?: string;
  vhdlFile?: string;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds the Synplify macro declarations for `family` in the install, through the install's own
 * VHDL location map; the Verilog file is the same file with a `.v` extension.
 */
export async function findMacroLibrary(
  installRoot: string,
  family: string,
): Promise<MacroLibrary | undefined> {
  const library = macroLibraryName(family);
  if (!library) {
    return undefined;
  }
  const lib = synplifyLibDir(installRoot);
  let map: Map<string, string>;
  try {
    map = parseLocationMap(await fs.readFile(path.join(lib, "vhd", "location.map"), "utf8"));
  } catch {
    return undefined;
  }
  const entry = map.get(library.toLowerCase());
  if (!entry) {
    return undefined;
  }
  const vhdl = path.join(lib, entry.replace(/^\$LIB[\\/]/, ""));
  const verilog = vhdl.replace(/\.vhdl?$/i, ".v");
  const out: MacroLibrary = { family, library };
  if (await exists(vhdl)) {
    out.vhdlFile = vhdl;
  }
  if (await exists(verilog)) {
    out.verilogFile = verilog;
  }
  return out.vhdlFile || out.verilogFile ? out : undefined;
}

export function hdlLanguageOf(file: string): "verilog" | "vhdl" | undefined {
  if (/\.(v|vh|sv|svh|vlog)$/i.test(file)) {
    return "verilog";
  }
  if (/\.(vhd|vhdl)$/i.test(file)) {
    return "vhdl";
  }
  return undefined;
}

/** Parses an HDL file by its extension. */
export function parseHdl(text: string, file: string): HdlModule[] {
  const lang = hdlLanguageOf(file);
  if (lang === "verilog") {
    return parseVerilogModules(text, file);
  }
  if (lang === "vhdl") {
    return parseVhdlDeclarations(text, file);
  }
  return [];
}

/**
 * The HDL files that may declare each component's top unit: the manifest's HDL sources, plus
 * `<component dir>/<name>.v|.vhd` next to the .cxf (where SmartDesign writes it).
 */
export function componentHdlCandidates(c: Component): string[] {
  const dir = path.dirname(c.cxfPath);
  const own = [".v", ".vhd"].map((e) => path.join(dir, `${c.name}${e}`));
  const listed = (c.manifest?.hdlSources ?? []).filter((f) => path.basename(f).startsWith(c.name));
  return [...new Set([...own, ...listed])];
}
