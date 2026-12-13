import type { HdlModule, HdlParam, HdlPort, PortDirection } from "./model";

/**
 * Reads module declarations (name, parameters, ports) from Verilog or SystemVerilog source.
 * Handles ANSI headers (`module m #(parameter P = 1) (input [3:0] a, output b);`) and the
 * Verilog-1995 style used by Libero's macro libraries and generated components (names in the
 * header, `input`/`output`/`parameter` declarations in the body). Module bodies are not parsed
 * beyond those declarations.
 */
export function parseVerilogModules(text: string, file = ""): HdlModule[] {
  const src = stripVerilogComments(text);
  const modules: HdlModule[] = [];
  const re = /\b(?:module|macromodule)\s+([A-Za-z_][\w$]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const name = m[1]!;
    const end = findKeyword(src, "endmodule", re.lastIndex);
    const body = src.slice(re.lastIndex, end < 0 ? src.length : end);
    modules.push({
      name,
      language: "verilog",
      ...parseModule(body),
      file,
      line: lineAt(src, m.index),
    });
    if (end < 0) {
      break;
    }
    re.lastIndex = end + "endmodule".length;
  }
  return modules;
}

/** Replaces comments and `(* *)` attributes with spaces, keeping newlines so offsets map to lines. */
export function stripVerilogComments(text: string): string {
  return text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|\(\*(?!\))[\s\S]*?\*\)|"(?:[^"\\\n]|\\.)*"/g, (s) =>
    s.startsWith('"') ? s : s.replace(/[^\n]/g, " "),
  );
}

function parseModule(body: string): { params: HdlParam[]; ports: HdlPort[] } {
  let i = skipSpace(body, 0);
  const params: HdlParam[] = [];
  if (body[i] === "#") {
    i = skipSpace(body, i + 1);
    if (body[i] === "(") {
      const close = matchParen(body, i);
      params.push(...parseParamList(body.slice(i + 1, close)));
      i = skipSpace(body, close + 1);
    }
  }
  let headerPorts: string[] = [];
  let ports: HdlPort[] = [];
  let rest = body;
  if (body[i] === "(") {
    const close = matchParen(body, i);
    const list = body.slice(i + 1, close);
    rest = body.slice(close + 1);
    if (/\b(input|output|inout)\b/.test(list)) {
      ports = parseAnsiPorts(list);
    } else {
      headerPorts = splitTop(list)
        .map((s) => s.trim())
        .filter((s) => /^[A-Za-z_][\w$]*$/.test(s));
    }
  } else {
    rest = body.slice(i);
  }

  // Body declarations: parameters, and directions of non-ANSI header ports.
  const declared = new Map<string, HdlPort>();
  for (const stmt of statements(rest)) {
    const dir = /^(input|output|inout)\b([\s\S]*)$/.exec(stmt);
    if (dir) {
      const { type, names } = splitDeclaration(dir[2]!);
      for (const n of names) {
        declared.set(n, { name: n, direction: dir[1] as PortDirection, type });
      }
      continue;
    }
    const par = /^parameter\b([\s\S]*)$/.exec(stmt);
    if (par) {
      params.push(...parseParamList(par[1]!));
    }
  }
  if (headerPorts.length > 0) {
    ports = headerPorts.map((n) => declared.get(n) ?? { name: n, direction: "inout", type: "" });
  }
  return { params, ports };
}

/** `input wire [3:0] a, b, output reg c` → ports with direction and range carried forward. */
function parseAnsiPorts(list: string): HdlPort[] {
  const ports: HdlPort[] = [];
  let direction: PortDirection = "inout";
  let type = "";
  for (const raw of splitTop(list)) {
    const item = raw.trim().replace(/\s+/g, " ");
    if (!item) {
      continue;
    }
    const dir = /^(input|output|inout)\b\s*(.*)$/.exec(item);
    let decl = item;
    if (dir) {
      direction = dir[1] as PortDirection;
      decl = dir[2]!;
      type = "";
    }
    const { type: t, names } = splitDeclaration(decl);
    if (dir || t) {
      type = t;
    }
    for (const n of names) {
      ports.push({ name: n, direction, type });
    }
  }
  return ports;
}

/** `wire signed [5:0] a, b` → type "[5:0]", names [a, b]. Net/variable keywords are dropped. */
function splitDeclaration(decl: string): { type: string; names: string[] } {
  let s = decl.trim();
  const ranges: string[] = [];
  s = s.replace(/\[[^\]]*\]/g, (r) => {
    ranges.push(r.replace(/\s+/g, ""));
    return " ";
  });
  const words = s
    .split(",")
    .map((w) => w.trim().split(/\s+/).pop() ?? "")
    .map((w) => w.replace(/=.*$/, ""))
    .filter((w) => /^[A-Za-z_][\w$]*$/.test(w) && !NET_WORDS.has(w));
  return { type: ranges[0] ?? "", names: words };
}

const NET_WORDS = new Set(["wire", "reg", "logic", "tri", "signed", "unsigned", "integer", "bit", "var"]);

/** `parameter [3:0] A = 4'h0, B = 2` (keyword optional) → params. */
function parseParamList(list: string): HdlParam[] {
  const params: HdlParam[] = [];
  for (const raw of splitTop(list)) {
    const item = raw
      .trim()
      .replace(/^(parameter|localparam)\b/, "")
      .trim();
    const eq = item.indexOf("=");
    const lhs = (eq < 0 ? item : item.slice(0, eq)).replace(/\[[^\]]*\]/g, " ").trim();
    const name = lhs.split(/\s+/).pop() ?? "";
    if (!/^[A-Za-z_][\w$]*$/.test(name)) {
      continue;
    }
    params.push({
      name,
      value:
        eq < 0
          ? ""
          : item
              .slice(eq + 1)
              .trim()
              .replace(/\s+/g, " "),
      type: "",
    });
  }
  return params;
}

/** Splits on `;`, returning trimmed statements with whitespace collapsed. */
function statements(body: string): string[] {
  return body
    .split(";")
    .map((s) => s.trim().replace(/\s+/g, " "))
    .filter(Boolean);
}

/** Splits on commas outside (), [] and {}. */
export function splitTop(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === "(" || c === "[" || c === "{") {
      depth++;
    } else if (c === ")" || c === "]" || c === "}") {
      depth--;
    } else if (c === "," && depth === 0) {
      out.push(list.slice(start, i));
      start = i + 1;
    }
  }
  out.push(list.slice(start));
  return out;
}

function matchParen(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "(") {
      depth++;
    } else if (s[i] === ")" && --depth === 0) {
      return i;
    }
  }
  return s.length;
}

function skipSpace(s: string, i: number): number {
  while (i < s.length && /\s/.test(s[i]!)) {
    i++;
  }
  return i;
}

function findKeyword(s: string, word: string, from: number): number {
  const re = new RegExp(`\\b${word}\\b`, "g");
  re.lastIndex = from;
  const m = re.exec(s);
  return m ? m.index : -1;
}

export function lineAt(s: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) {
    if (s.charCodeAt(i) === 10) {
      line++;
    }
  }
  return line;
}
