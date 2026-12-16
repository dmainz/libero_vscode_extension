/**
 * Maps a SmartTime pin ("u_cnt/q[1]:CLK", "acc_Z[31]:D") back to the HDL line that declares
 * the register or signal. The instance path is resolved through the synthesized netlist
 * (synthesis/<root>.vm), whose module names Synplify may suffix for parameter values
 * (counter → counter_8s); the leaf name loses Synplify's suffixes (_Z, _RNI…, _cry…) until it
 * matches a declaration in the module's source. Best effort: falls back to the module line.
 */
import type { HdlModule } from "../hdl/model";
import { moduleAt, type Netlist } from "../netlist/verilogNetlist";
import { splitTimingPin } from "./timing";

export interface SourceLocation {
  file: string;
  /** 1-based. */
  line: number;
  module: string;
  /** The declared name found, when the line is its declaration rather than the module header. */
  signal?: string;
}

export interface PathSourceContext {
  top: string;
  modules: readonly HdlModule[];
  netlist?: Netlist;
  readFile: (file: string) => Promise<string | undefined>;
}

/** The HDL module a (possibly Synplify-renamed) netlist module comes from. */
export function hdlModuleFor(netlistName: string, modules: readonly HdlModule[]): HdlModule | undefined {
  const lower = netlistName.toLowerCase();
  const exact =
    modules.find((m) => m.name === netlistName) ?? modules.find((m) => m.name.toLowerCase() === lower);
  if (exact) {
    return exact;
  }
  return modules
    .filter((m) => lower.startsWith(`${m.name.toLowerCase()}_`))
    .sort((a, b) => b.name.length - a.name.length)[0];
}

/** Names to try for a netlist leaf, most specific first: "acc_Z[31]" → acc_Z, acc. */
export function leafCandidates(leaf: string): string[] {
  const base = leaf
    .replace(/^\\/, "")
    .replace(/\s+$/, "")
    .replace(/\[[^\]]*\]/g, "");
  const out: string[] = [];
  let cur = base;
  for (;;) {
    if (cur && !out.includes(cur)) {
      out.push(cur);
    }
    const i = cur.lastIndexOf("_");
    if (i <= 0) {
      break;
    }
    cur = cur.slice(0, i);
  }
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const VERILOG_DECL = /\b(reg|wire|logic|bit|integer|input|output|inout|var)\b/;
const VHDL_DECL = /\b(signal|variable)\b|:\s*(in|out|inout|buffer)\b/i;

/** The 1-based line declaring `name` in the module that starts at `startLine`, if any. */
export function findDeclaration(
  text: string,
  startLine: number,
  name: string,
  vhdl: boolean,
): number | undefined {
  const lines = text.split(/\r?\n/);
  const word = new RegExp(`(^|[^\\w$])${escapeRe(name)}(?![\\w$])`, vhdl ? "i" : "");
  const end = vhdl ? lines.length : lines.findIndex((l, i) => i >= startLine - 1 && /\bendmodule\b/.test(l));
  const last = end < 0 ? lines.length : end;
  let assigned: number | undefined;
  for (let i = Math.max(0, startLine - 1); i < last; i++) {
    const l = lines[i]!.replace(vhdl ? /--.*$/ : /\/\/.*$/, "");
    if (!word.test(l)) {
      continue;
    }
    if ((vhdl ? VHDL_DECL : VERILOG_DECL).test(l)) {
      return i + 1;
    }
    if (assigned === undefined && new RegExp(`${escapeRe(name)}\\s*(\\[[^\\]]*\\])?\\s*(<=|=)`).test(l)) {
      assigned = i + 1;
    }
  }
  return assigned;
}

export async function locateTimingPin(
  pin: string,
  ctx: PathSourceContext,
): Promise<SourceLocation | undefined> {
  const { path: instPath, leaf } = splitTimingPin(pin);
  let netlistModule = ctx.top;
  if (instPath.length > 0) {
    const m = ctx.netlist ? moduleAt(ctx.netlist, ctx.top, instPath) : undefined;
    if (!m) {
      return undefined;
    }
    netlistModule = m.name;
  }
  const mod = hdlModuleFor(netlistModule, ctx.modules);
  if (!mod) {
    return undefined;
  }
  const text = await ctx.readFile(mod.file);
  if (text !== undefined) {
    for (const name of leafCandidates(leaf)) {
      const line = findDeclaration(text, mod.line, name, mod.language === "vhdl");
      if (line !== undefined) {
        return { file: mod.file, line, module: mod.name, signal: name };
      }
    }
  }
  return { file: mod.file, line: mod.line, module: mod.name };
}
