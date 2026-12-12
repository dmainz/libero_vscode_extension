/**
 * Low-level reader for Libero .prjx files.
 *
 * Format as observed in Libero 2026.1 (see docs/spikes/M0-project-settings.md):
 *   KEY <name> "<value>"                      top-level scalar settings
 *   LIST <name> | LIST "<a>","<b>",...        opens a (possibly nested) list
 *   ENDLIST                                   closes the innermost list
 *   anything else                             a raw line inside the current list
 *
 * This module only builds the tree. Meaning (files, associations, ...) is
 * extracted in reader.ts. The extension never writes .prjx files.
 */

export interface PrjxLine {
  kind: "line";
  text: string;
  /** 1-based line number in the source file. */
  line: number;
}

export interface PrjxList {
  kind: "list";
  /** First quoted argument, or the bare word after LIST. */
  name: string;
  /** All header arguments (quoted values unquoted). `args[0] === name`. */
  args: string[];
  line: number;
  children: PrjxNode[];
}

export type PrjxNode = PrjxLine | PrjxList;

export interface PrjxDocument {
  keys: Map<string, string>;
  /** Top-level lists in file order. */
  lists: PrjxList[];
}

export class PrjxParseError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(`line ${line}: ${message}`);
    this.name = "PrjxParseError";
  }
}

const KEY_RE = /^KEY\s+(\S+)\s+"(.*)"\s*$/;

export function parsePrjx(text: string): PrjxDocument {
  const keys = new Map<string, string>();
  const lists: PrjxList[] = [];
  const stack: PrjxList[] = [];
  const lines = text.split(/\r?\n/);

  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    const line = raw.trimEnd();
    if (line === "") {
      return;
    }
    if (line === "ENDLIST") {
      if (stack.length === 0) {
        throw new PrjxParseError("ENDLIST without a matching LIST", lineNo);
      }
      stack.pop();
      return;
    }
    if (line.startsWith("LIST ")) {
      const args = parseHeaderArgs(line.slice(5).trim());
      const list: PrjxList = { kind: "list", name: args[0] ?? "", args, line: lineNo, children: [] };
      const parent = stack[stack.length - 1];
      if (parent) {
        parent.children.push(list);
      } else {
        lists.push(list);
      }
      stack.push(list);
      return;
    }
    const current = stack[stack.length - 1];
    if (!current) {
      const m = KEY_RE.exec(line);
      if (m) {
        keys.set(m[1]!, m[2]!);
      }
      // Unknown top-level lines are ignored so newer Libero versions do not break reading.
      return;
    }
    current.children.push({ kind: "line", text: line, line: lineNo });
  });

  const open = stack[stack.length - 1];
  if (open) {
    throw new PrjxParseError(`LIST ${open.name} is never closed`, open.line);
  }
  return { keys, lists };
}

/**
 * Split `"a","b",c` into `["a","b","c"]`. A bare header (`FileManager`) gives one element.
 */
export function parseHeaderArgs(header: string): string[] {
  if (!header.startsWith('"')) {
    return [header];
  }
  const out: string[] = [];
  const re = /"([^"]*)"\s*(?:,|$)/y;
  let pos = 0;
  while (pos < header.length) {
    re.lastIndex = pos;
    const m = re.exec(header);
    if (!m) {
      break;
    }
    out.push(m[1]!);
    pos = re.lastIndex;
  }
  return out;
}

export function childLists(list: PrjxList | PrjxDocument): PrjxList[] {
  const nodes: PrjxNode[] = "children" in list ? list.children : list.lists;
  return nodes.filter((n): n is PrjxList => n.kind === "list");
}

export function findList(parent: PrjxList | PrjxDocument, name: string): PrjxList | undefined {
  return childLists(parent).find((l) => l.name === name);
}

export function rawLines(list: PrjxList): PrjxLine[] {
  return list.children.filter((n): n is PrjxLine => n.kind === "line");
}

export interface ValueRecord {
  /** The quoted text after VALUE. */
  value: string;
  /** Attribute lines such as STATE="utd"; repeated attributes (PARENT) keep every value. */
  attrs: Map<string, string[]>;
  line: number;
}

const VALUE_RE = /^VALUE\s+"(.*)"\s*$/;
const ATTR_RE = /^([A-Za-z_][A-Za-z0-9_]*)="(.*)"\s*$/;

/**
 * Read `VALUE "..."` entries from a list. In FileManager each VALUE is followed by
 * attribute lines and closed by ENDFILE; in association lists VALUE lines stand alone.
 * Both shapes are handled: a record ends at ENDFILE or at the next VALUE.
 */
export function valueRecords(list: PrjxList): ValueRecord[] {
  const out: ValueRecord[] = [];
  let current: ValueRecord | undefined;
  for (const node of list.children) {
    if (node.kind !== "line") {
      current = undefined;
      continue;
    }
    const v = VALUE_RE.exec(node.text);
    if (v) {
      current = { value: v[1]!, attrs: new Map(), line: node.line };
      out.push(current);
      continue;
    }
    if (node.text === "ENDFILE") {
      current = undefined;
      continue;
    }
    const a = ATTR_RE.exec(node.text);
    if (a && current) {
      const existing = current.attrs.get(a[1]!);
      if (existing) {
        existing.push(a[2]!);
      } else {
        current.attrs.set(a[1]!, [a[2]!]);
      }
    }
  }
  return out;
}

/** Split `"<project>/hdl/top.v,hdl"` into path and Libero file kind (text after the last comma). */
export function splitPathKind(value: string): { path: string; kind: string } {
  const i = value.lastIndexOf(",");
  if (i < 0) {
    return { path: value, kind: "" };
  }
  return { path: value.slice(0, i), kind: value.slice(i + 1) };
}
