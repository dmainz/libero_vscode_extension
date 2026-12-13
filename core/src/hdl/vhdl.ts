import type { HdlModule, HdlParam, HdlPort, PortDirection } from "./model";
import { lineAt } from "./verilog";

/**
 * Reads entity and component declarations (generics and ports) from VHDL source. A component in
 * a package (as in Libero's macro library) and an entity in a design file give the same result.
 */
export function parseVhdlDeclarations(text: string, file = ""): HdlModule[] {
  const src = text.replace(/--[^\n]*/g, (s) => " ".repeat(s.length));
  const out: HdlModule[] = [];
  // Declarations start a line; this skips "end component", "entity work.x" instantiations and
  // attribute specifications such as "attribute a of X: component is ...".
  const re = /^[ \t]*(entity|component)\s+([A-Za-z]\w*)\b(?!\s*[.:])/gim;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (m[2]!.toLowerCase() === "is") {
      continue;
    }
    const kind = m[1]!.toLowerCase();
    const endRe = kind === "component" ? /\bend\s+component\b/gi : /\bend\b(\s+entity)?[^;]*;/gi;
    endRe.lastIndex = re.lastIndex;
    const end = endRe.exec(src);
    const body = src.slice(re.lastIndex, end ? end.index : src.length);
    const generics = clause(body, "generic");
    const ports = clause(body, "port");
    out.push({
      name: m[2]!,
      language: "vhdl",
      params: generics ? parseGenerics(generics) : [],
      ports: ports ? parsePorts(ports) : [],
      file,
      line: lineAt(src, m.index),
    });
    if (end) {
      re.lastIndex = end.index + end[0].length;
    }
  }
  return out;
}

/** Text inside `generic ( ... )` or `port ( ... )`, or undefined. */
function clause(body: string, word: string): string | undefined {
  const m = new RegExp(`\\b${word}\\s*\\(`, "i").exec(body);
  if (!m) {
    return undefined;
  }
  const open = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = open; i < body.length; i++) {
    if (body[i] === "(") {
      depth++;
    } else if (body[i] === ")" && --depth === 0) {
      return body.slice(open + 1, i);
    }
  }
  return body.slice(open + 1);
}

/** Splits on `;` outside parentheses. */
function items(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === "(") {
      depth++;
    } else if (c === ")") {
      depth--;
    } else if (c === ";" && depth === 0) {
      out.push(list.slice(start, i));
      start = i + 1;
    }
  }
  out.push(list.slice(start));
  return out.map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean);
}

function parseGenerics(list: string): HdlParam[] {
  const out: HdlParam[] = [];
  for (const item of items(list)) {
    const m = /^([\w\s,]+):\s*([^:]*?)\s*(?::=\s*(.*))?$/.exec(item);
    if (!m) {
      continue;
    }
    for (const name of names(m[1]!)) {
      out.push({ name, type: m[2]!.trim(), value: (m[3] ?? "").trim() });
    }
  }
  return out;
}

const DIRECTIONS: Record<string, PortDirection> = {
  in: "input",
  out: "output",
  inout: "inout",
  buffer: "output",
};

function parsePorts(list: string): HdlPort[] {
  const out: HdlPort[] = [];
  for (const item of items(list)) {
    const m = /^(?:signal\s+)?([\w\s,]+):\s*(in|out|inout|buffer)\s+(.*?)(?:\s*:=.*)?$/i.exec(item);
    if (!m) {
      continue;
    }
    for (const name of names(m[1]!)) {
      out.push({ name, direction: DIRECTIONS[m[2]!.toLowerCase()]!, type: m[3]!.trim() });
    }
  }
  return out;
}

function names(list: string): string[] {
  return list
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z]\w*$/.test(s));
}
