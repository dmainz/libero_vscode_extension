/**
 * Libero's tool reports (compile resources, SmartTime timing, ...) as a tree of sections,
 * texts and tables. Libero 2026.1 writes them as XML (<doc>, <title>, <text>, <section>,
 * <name>, <table>, <header>, <row>, <cell>) in batch runs; the GUI writes the same content as
 * HTML through rptstyle.xsl (h1 = title, h2..h6 = nested sections, p = text, th/td = cells).
 * Both read into the same model.
 */

export interface ReportTable {
  header: string[];
  rows: string[][];
}

export type ReportItem =
  | { kind: "text"; text: string }
  | { kind: "table"; table: ReportTable }
  | { kind: "section"; section: ReportSection };

export interface ReportSection {
  name: string;
  items: ReportItem[];
}

export interface ReportDoc {
  title: string;
  items: ReportItem[];
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : all;
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

function clean(s: string): string {
  return decodeEntities(s).replace(/\s+/g, " ").trim();
}

const TOKEN_RE = /<!--[\s\S]*?-->|<[?!][^>]*>|<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>|([^<]+)/g;

interface Token {
  close: boolean;
  tag?: string;
  selfClose: boolean;
  text?: string;
}

function* tokens(src: string): Generator<Token> {
  TOKEN_RE.lastIndex = 0;
  for (let m = TOKEN_RE.exec(src); m; m = TOKEN_RE.exec(src)) {
    if (m[5] !== undefined) {
      yield { close: false, selfClose: false, text: m[5] };
    } else if (m[2]) {
      yield { close: m[1] === "/", tag: m[2].toLowerCase(), selfClose: m[4] === "/" };
    }
  }
}

/** True when the text is Libero's XML report form rather than its HTML rendering. */
export function isXmlReport(text: string): boolean {
  return (
    /^\s*(<\?xml[^>]*>\s*)*(<\?xml-stylesheet[^>]*>\s*)*<doc[\s>]/i.test(text) ||
    /<doc>/.test(text.slice(0, 2000))
  );
}

export function parseReport(text: string): ReportDoc {
  return isXmlReport(text) ? parseXmlReport(text) : parseHtmlReport(text);
}

/** Builder shared by both readers: a section stack plus the table being filled. */
class Builder {
  readonly doc: ReportDoc = { title: "", items: [] };
  private stack: { items: ReportItem[] }[] = [this.doc];
  table?: ReportTable;
  row?: string[];
  inHeader = false;
  cell?: string;

  get items(): ReportItem[] {
    return this.stack[this.stack.length - 1]!.items;
  }

  get depth(): number {
    return this.stack.length - 1;
  }

  openSection(name: string): void {
    const section: ReportSection = { name, items: [] };
    this.items.push({ kind: "section", section });
    this.stack.push(section);
  }

  closeSection(): void {
    if (this.stack.length > 1) {
      this.stack.pop();
    }
  }

  /** Renames the innermost open section (the XML <name> comes after <section>). */
  nameSection(name: string): void {
    const top = this.stack[this.stack.length - 1] as ReportSection;
    if (this.stack.length > 1) {
      top.name = name;
    }
  }

  text(t: string): void {
    this.items.push({ kind: "text", text: t });
  }

  openTable(): void {
    this.table = { header: [], rows: [] };
    this.items.push({ kind: "table", table: this.table });
  }

  closeTable(): void {
    this.table = undefined;
    this.row = undefined;
  }

  openRow(header: boolean): void {
    this.row = [];
    this.inHeader = header;
  }

  closeRow(): void {
    if (this.table && this.row) {
      if (this.inHeader) {
        this.table.header = this.row;
      } else if (this.row.length > 0) {
        this.table.rows.push(this.row);
      }
    }
    this.row = undefined;
    this.inHeader = false;
  }

  emptyCell(): void {
    this.row?.push("");
  }

  closeCell(): void {
    this.row?.push(clean(this.cell ?? ""));
    this.cell = undefined;
  }
}

export function parseXmlReport(text: string): ReportDoc {
  const b = new Builder();
  let capture: "title" | "text" | "name" | undefined;
  let buf = "";
  for (const t of tokens(text)) {
    if (t.text !== undefined) {
      if (b.cell !== undefined) {
        b.cell += t.text;
      } else if (capture) {
        buf += t.text;
      }
      continue;
    }
    const tag = t.tag!;
    if (t.selfClose) {
      if (tag === "cell") {
        b.emptyCell();
      } else if (tag === "section") {
        b.openSection("");
        b.closeSection();
      }
      continue;
    }
    if (!t.close) {
      switch (tag) {
        case "title":
        case "text":
        case "name":
          capture = tag;
          buf = "";
          break;
        case "section":
          b.openSection("");
          break;
        case "table":
          b.openTable();
          break;
        case "header":
          b.openRow(true);
          break;
        case "row":
          b.openRow(false);
          break;
        case "cell":
          b.cell = "";
          break;
      }
      continue;
    }
    switch (tag) {
      case "title":
        b.doc.title = clean(buf);
        capture = undefined;
        break;
      case "text":
        if (capture === "text") {
          const s = clean(buf);
          if (s) {
            b.text(s);
          }
        }
        capture = undefined;
        break;
      case "name":
        b.nameSection(clean(buf));
        capture = undefined;
        break;
      case "section":
        b.closeSection();
        break;
      case "table":
        b.closeTable();
        break;
      case "header":
      case "row":
        b.closeRow();
        break;
      case "cell":
        b.closeCell();
        break;
    }
  }
  return b.doc;
}

export function parseHtmlReport(text: string): ReportDoc {
  const b = new Builder();
  const body = text.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, "");
  let capture: { tag: string; level: number } | undefined;
  let buf = "";
  let rowHasTh = false;
  for (const t of tokens(body)) {
    if (t.text !== undefined) {
      if (b.cell !== undefined) {
        b.cell += t.text;
      } else if (capture) {
        buf += t.text;
      }
      continue;
    }
    const tag = t.tag!;
    const heading = /^h([1-6])$/.exec(tag);
    if (t.selfClose) {
      if (tag === "td" || tag === "th") {
        rowHasTh ||= tag === "th";
        b.emptyCell();
      } else if (tag === "br" && b.cell !== undefined) {
        b.cell += " ";
      }
      continue;
    }
    if (!t.close) {
      if (heading) {
        capture = { tag, level: Number(heading[1]) };
        buf = "";
      } else if (tag === "p") {
        capture = { tag, level: 0 };
        buf = "";
      } else if (tag === "table") {
        b.openTable();
      } else if (tag === "tr") {
        b.openRow(false);
        rowHasTh = false;
      } else if (tag === "td" || tag === "th") {
        rowHasTh ||= tag === "th";
        b.cell = "";
      }
      continue;
    }
    if (heading && capture?.tag === tag) {
      const name = clean(buf);
      const level = capture.level;
      capture = undefined;
      if (level === 1) {
        b.doc.title = name;
        continue;
      }
      while (b.depth >= level - 1) {
        b.closeSection();
      }
      b.openSection(name);
    } else if (tag === "p" && capture?.tag === "p") {
      const s = clean(buf);
      capture = undefined;
      if (s) {
        b.text(s);
      }
    } else if (tag === "table") {
      b.closeTable();
    } else if (tag === "tr") {
      if (rowHasTh && b.table && b.table.header.length === 0 && b.table.rows.length === 0) {
        b.inHeader = true;
      }
      b.closeRow();
    } else if (tag === "td" || tag === "th") {
      b.closeCell();
    }
  }
  return b.doc;
}

/** Every section, depth first, with the names of its enclosing sections. */
export function* walkSections(
  items: ReportItem[],
  parents: string[] = [],
): Generator<{ section: ReportSection; parents: string[] }> {
  for (const it of items) {
    if (it.kind === "section") {
      yield { section: it.section, parents };
      yield* walkSections(it.section.items, [...parents, it.section.name]);
    }
  }
}

/** The first section with this name, at any depth. */
export function findSection(doc: ReportDoc | ReportSection, name: string): ReportSection | undefined {
  for (const { section } of walkSections(doc.items)) {
    if (section.name === name) {
      return section;
    }
  }
  return undefined;
}

/** Tables directly inside these items. */
export function tablesOf(items: ReportItem[]): ReportTable[] {
  return items.flatMap((it) => (it.kind === "table" ? [it.table] : []));
}

/** Texts directly inside these items. */
export function textsOf(items: ReportItem[]): string[] {
  return items.flatMap((it) => (it.kind === "text" ? [it.text] : []));
}

/** Rows of a two-column key/value table as a map. */
export function keyValues(table: ReportTable | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of table?.rows ?? []) {
    if (r.length >= 2 && r[0]) {
      out[r[0]] = r[1]!;
    }
  }
  return out;
}

/** "1.234" → 1.234; "", "N/A", "N/C", "-" → undefined. */
export function reportNumber(s: string | undefined): number | undefined {
  if (s === undefined) {
    return undefined;
  }
  const t = s.trim();
  if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t)) {
    return undefined;
  }
  return Number(t);
}
