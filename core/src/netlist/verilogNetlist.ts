import { promises as fs } from "node:fs";
import * as path from "node:path";

/**
 * Reader for the structural Verilog netlist synthesis writes (`<project>/synthesis/<root>.vm`),
 * so SDC `get_cells`, `get_pins` and `get_nets` can be completed and checked (plan M6).
 *
 * Synthesis keeps the hierarchy: one module per design module, with port and wire declarations
 * and instances of primitives (`SLE`, `CFG2`, ...) or of other modules. Names are the netlist's:
 * bus-bit instances are escaped (`\din_r[0] `), nets get suffixes (`s1_Z`), and parameterized
 * modules are renamed (`counter_8s`). SDC names hierarchy with `/` and a pin `inst/PIN`; Libero
 * 2026.1's SDC check rejects the `inst:PIN` form the help also shows (spike notes).
 */

export interface NetlistInstance {
  name: string;
  /** The primitive or module instantiated. */
  cell: string;
  /** Pins connected by name (`.CLK(clk)` → `CLK`). */
  pins: string[];
}

export interface NetlistModule {
  name: string;
  /** Port names, bus bits expanded (`count[0]`). */
  ports: string[];
  /** Nets declared in the module (ports included), bus bits expanded. */
  nets: string[];
  instances: NetlistInstance[];
}

export type Netlist = Map<string, NetlistModule>;

/** Largest bus expanded bit by bit; wider ones keep only their base name. */
const MAX_BUS = 4096;

type Tok = { t: string; kind: "id" | "num" | "punct" };

function lex(text: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i]!;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
    } else if (c === "/" && text[i + 1] === "/") {
      const e = text.indexOf("\n", i);
      i = e < 0 ? n : e + 1;
    } else if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2);
      i = e < 0 ? n : e + 2;
    } else if (c === "(" && text[i + 1] === "*" && text[i + 2] !== ")") {
      // Attribute `(* ... *)`.
      const e = text.indexOf("*)", i + 2);
      i = e < 0 ? n : e + 2;
    } else if (c === "\\") {
      // Escaped identifier: up to the next whitespace.
      let e = i + 1;
      while (e < n && !/\s/.test(text[e]!)) {
        e++;
      }
      out.push({ t: text.slice(i + 1, e), kind: "id" });
      i = e;
    } else if (/[A-Za-z_]/.test(c)) {
      let e = i + 1;
      while (e < n && /[\w$]/.test(text[e]!)) {
        e++;
      }
      out.push({ t: text.slice(i, e), kind: "id" });
      i = e;
    } else if (/[0-9']/.test(c)) {
      let e = i + 1;
      while (e < n && /[\w']/.test(text[e]!)) {
        e++;
      }
      out.push({ t: text.slice(i, e), kind: "num" });
      i = e;
    } else if (c === '"') {
      let e = i + 1;
      while (e < n && text[e] !== '"') {
        e += text[e] === "\\" ? 2 : 1;
      }
      out.push({ t: text.slice(i, e + 1), kind: "num" });
      i = e + 1;
    } else {
      out.push({ t: c, kind: "punct" });
      i++;
    }
  }
  return out;
}

const DECL = new Set(["wire", "reg", "tri", "supply0", "supply1", "wand", "wor", "logic"]);
const DIR = new Set(["input", "output", "inout"]);
const SKIP = new Set([
  "assign",
  "parameter",
  "localparam",
  "defparam",
  "genvar",
  "timeunit",
  "timeprecision",
]);

/** Expands `name` over `[msb:lsb]`, or the base name when the range is not two plain numbers. */
function bits(name: string, range: [string, string] | undefined): string[] {
  if (!range) {
    return [name];
  }
  const a = /^\d+$/.test(range[0]) ? Number(range[0]) : NaN;
  const b = /^\d+$/.test(range[1]) ? Number(range[1]) : NaN;
  if (Number.isNaN(a) || Number.isNaN(b) || Math.abs(a - b) >= MAX_BUS) {
    return [name];
  }
  const out: string[] = [];
  for (let k = Math.min(a, b); k <= Math.max(a, b); k++) {
    out.push(`${name}[${k}]`);
  }
  return out;
}

/** Parses a structural Verilog netlist into its modules. Behavioural code is skipped, not read. */
export function parseVerilogNetlist(text: string): Netlist {
  const toks = lex(text);
  const mods: Netlist = new Map();
  let i = 0;
  const at = (k = 0) => toks[i + k]?.t;
  const skipTo = (t: string) => {
    while (i < toks.length && toks[i]!.t !== t) {
      i++;
    }
    i++;
  };
  /** Skips a balanced group starting at the current `(` or `[` or `{`. */
  const skipGroup = () => {
    const open = at()!;
    const close = open === "(" ? ")" : open === "[" ? "]" : "}";
    let depth = 0;
    while (i < toks.length) {
      const t = toks[i++]!.t;
      if (t === open) {
        depth++;
      } else if (t === close && --depth === 0) {
        return;
      }
    }
  };
  /** Reads `[a:b]` at the current position, if any. */
  const range = (): [string, string] | undefined => {
    if (at() !== "[") {
      return undefined;
    }
    if (at(2) === ":" && at(4) === "]") {
      const r: [string, string] = [at(1)!, at(3)!];
      i += 5;
      return r;
    }
    skipGroup();
    return ["?", "?"];
  };
  /** Reads a declaration after its keyword: `[wire|reg] [signed] [range] a, b [= x], c;` */
  let ports = new Set<string>();
  let nets = new Set<string>();
  const decl = (isPort: boolean, stops: string[]) => {
    while (at() && (DECL.has(at()!) || at() === "signed" || at() === "unsigned")) {
      i++;
    }
    const r = range();
    while (i < toks.length && !stops.includes(at()!)) {
      const t = toks[i]!;
      if (t.kind === "id" && !DIR.has(t.t) && !DECL.has(t.t)) {
        i++;
        const b = bits(t.t, r ?? range());
        for (const x of b) {
          if (isPort) {
            ports.add(x);
          }
          nets.add(x);
        }
        if (at() === "=") {
          while (i < toks.length && at() !== "," && !stops.includes(at()!)) {
            if (at() === "(" || at() === "{" || at() === "[") {
              skipGroup();
            } else {
              i++;
            }
          }
        }
      } else if (t.t === "(" || t.t === "[" || t.t === "{") {
        skipGroup();
      } else if (DIR.has(t.t)) {
        return;
      } else {
        i++;
      }
    }
  };

  while (i < toks.length) {
    if (at() !== "module" && at() !== "macromodule") {
      i++;
      continue;
    }
    i++;
    const m: NetlistModule = { name: at() ?? "", ports: [], nets: [], instances: [] };
    ports = new Set();
    nets = new Set();
    i++;
    if (at() === "#") {
      i++;
      skipGroup();
    }
    // Header: `(a, b, c)` or ANSI `(input clk, output [7:0] q)`.
    if (at() === "(") {
      i++;
      while (i < toks.length && at() !== ")") {
        if (DIR.has(at()!)) {
          i++;
          decl(true, [")", ";"]);
        } else if (toks[i]!.kind === "id") {
          ports.add(at()!);
          nets.add(at()!);
          i++;
        } else {
          i++;
        }
      }
      i++;
    }
    skipTo(";");
    // Body.
    while (i < toks.length && at() !== "endmodule") {
      const t = at()!;
      if (DIR.has(t)) {
        i++;
        // A port listed in the header is redeclared with its range: drop the plain name.
        const before = new Set(ports);
        decl(true, [";"]);
        for (const p of ports) {
          const base = p.replace(/\[\d+\]$/, "");
          if (!before.has(p) && base !== p && before.has(base)) {
            ports.delete(base);
            nets.delete(base);
          }
        }
        i++;
      } else if (DECL.has(t)) {
        decl(false, [";"]);
        i++;
      } else if (SKIP.has(t) || t === "always" || t === "initial" || t === "function" || t === "task") {
        if (t === "function" || t === "task") {
          skipTo(t === "function" ? "endfunction" : "endtask");
        } else if (t === "always" || t === "initial") {
          // Behavioural block: skip a begin/end body or one statement.
          i++;
          skipStatement();
        } else {
          skipTo(";");
        }
      } else if (toks[i]!.kind === "id") {
        // Instances: `CELL [#(...)] name [range] (conns) [, name2 (conns)] ;`
        const cell = t;
        i++;
        if (at() === "#") {
          i++;
          if (at() === "(") {
            skipGroup();
          } else {
            i++;
          }
        }
        while (i < toks.length && toks[i]!.kind === "id") {
          const name = at()!;
          i++;
          const r = range();
          const pins: string[] = [];
          if (at() === "(") {
            let depth = 0;
            while (i < toks.length) {
              const x = at()!;
              if (x === "(") {
                depth++;
              } else if (x === ")" && --depth === 0) {
                i++;
                break;
              } else if (x === "." && depth === 1 && toks[i + 1]?.kind === "id") {
                pins.push(toks[i + 1]!.t);
              }
              i++;
            }
          }
          for (const n of bits(name, r && r[0] !== "?" ? r : undefined)) {
            m.instances.push({ name: n, cell, pins });
          }
          if (at() === ",") {
            i++;
          }
        }
        skipTo(";");
      } else {
        i++;
      }
    }
    i++;
    m.ports = [...ports];
    m.nets = [...nets];
    mods.set(m.name, m);
  }
  return mods;

  function skipStatement() {
    while (at() === "@" || at() === "#") {
      i++;
      if (at() === "(") {
        skipGroup();
      } else {
        i++;
      }
    }
    if (at() === "begin") {
      let depth = 0;
      while (i < toks.length) {
        const x = toks[i++]!.t;
        if (x === "begin" || x === "case" || x === "fork") {
          depth++;
        } else if ((x === "end" || x === "endcase" || x === "join") && --depth === 0) {
          return;
        }
      }
    } else {
      skipTo(";");
    }
  }
}

/** Every hierarchical name in the design below `top`, as SDC writes them. */
export interface NetlistNames {
  top: string;
  /** Primitive instances, `u_cnt/q[3]` (module instances such as `u_cnt` are not cells). */
  cells: Set<string>;
  /** Primitive pins, `u_cnt/q[3]/CLK`. */
  pins: Set<string>;
  /** Nets at every level, bus bits only: `u_sync/s1_Z`, `count_c[0]` (not `count_c`). */
  nets: Set<string>;
}

/** Most names kept, so a huge design cannot exhaust the server; past it, matching is partial. */
const MAX_NAMES = 2_000_000;

export function netlistNames(nl: Netlist, top: string): NetlistNames {
  const out: NetlistNames = { top, cells: new Set(), pins: new Set(), nets: new Set() };
  let count = 0;
  const walk = (mod: NetlistModule, prefix: string, depth: number) => {
    if (depth > 64 || count > MAX_NAMES) {
      return;
    }
    for (const n of mod.nets) {
      out.nets.add(prefix + n);
      count++;
    }
    for (const inst of mod.instances) {
      const name = prefix + inst.name;
      const child = nl.get(inst.cell);
      if (child) {
        // Libero's timing view is flat: a module instance is neither a cell nor has pins.
        walk(child, `${name}/`, depth + 1);
        continue;
      }
      out.cells.add(name);
      count++;
      for (const p of inst.pins) {
        out.pins.add(`${name}/${p}`);
        count++;
      }
    }
  };
  const m = nl.get(top);
  if (m) {
    walk(m, "", 0);
  }
  return out;
}

/** The module an instance path leads to (`["u_cnt"]` → counter_8s), the top for `[]`. */
export function moduleAt(nl: Netlist, top: string, instPath: string[]): NetlistModule | undefined {
  let m = nl.get(top);
  for (const seg of instPath) {
    const inst = m?.instances.find((x) => x.name === seg);
    m = inst ? nl.get(inst.cell) : undefined;
  }
  return m;
}

export type NetlistObjectKind = "cells" | "pins" | "nets";

/**
 * Converts an SDC object pattern to a RegExp: `*` and `?` are wildcards (crossing `/`, to stay
 * lenient), brackets are literal (`PRDATA[*]` is a bus) and `\` escapes.
 */
export function sdcPatternRegExp(pattern: string): RegExp {
  const p = pattern;
  let re = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === "\\" && i + 1 < p.length) {
      re += escapeRe(p[++i]!);
    } else if (c === "*") {
      re += ".*";
    } else if (c === "?") {
      re += ".";
    } else {
      re += escapeRe(c);
    }
  }
  return new RegExp(`^${re}$`);
}

function escapeRe(c: string): string {
  return /[.*+?^${}()|[\]\\/]/.test(c) ? `\\${c}` : c;
}

/** Whether any name of the kind matches the pattern. */
export function netlistMatches(names: NetlistNames, kind: NetlistObjectKind, pattern: string): boolean {
  const set = names[kind];
  if (!/[*?\\]/.test(pattern)) {
    return set.has(pattern);
  }
  const re = sdcPatternRegExp(pattern);
  for (const n of set) {
    if (re.test(n)) {
      return true;
    }
  }
  return false;
}

/** Where synthesis writes the netlist for a root module. */
export function netlistPath(projectDir: string, root: string): string {
  return path.join(projectDir, "synthesis", `${root}.vm`);
}

export interface NetlistStatus {
  file: string;
  mtimeMs: number;
  /** True when an HDL file synthesis read, or one given, changed after the netlist was written. */
  stale: boolean;
  /** The newer file, for the message. */
  newer?: string;
}

/**
 * The netlist's date against its sources: the files synthesis listed beside it
 * (`project_rtls.txt`, one quoted path per line) and the project's HDL files. Undefined when
 * there is no netlist.
 */
export async function netlistStatus(
  file: string,
  hdlFiles: string[] = [],
): Promise<NetlistStatus | undefined> {
  let mtimeMs: number;
  try {
    mtimeMs = (await fs.stat(file)).mtimeMs;
  } catch {
    return undefined;
  }
  const sources = new Set(hdlFiles);
  try {
    const listed = await fs.readFile(path.join(path.dirname(file), "project_rtls.txt"), "utf8");
    for (const line of listed.split(/\r?\n/)) {
      const f = line.trim().replace(/^"|"$/g, "");
      if (f) {
        sources.add(f);
      }
    }
  } catch {
    // No list: the project's HDL files only.
  }
  for (const f of sources) {
    try {
      if ((await fs.stat(f)).mtimeMs > mtimeMs) {
        return { file, mtimeMs, stale: true, newer: f };
      }
    } catch {
      // A source that is gone does not make the netlist stale by itself.
    }
  }
  return { file, mtimeMs, stale: false };
}
