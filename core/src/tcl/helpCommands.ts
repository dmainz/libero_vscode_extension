import { promises as fs } from "node:fs";
import * as path from "node:path";
import type { DialectCommands, TclCommand, TclDialect, TclFlag } from "./schema";

/**
 * Command names, flags and enumerated values read at run time from the Tcl Command Reference in
 * the user's installed help (Designer/doc/libero_help/*.html; 2026.1, chapter 21). Only names and
 * values are kept; no description text.
 *
 * Seen in 2026.1 (docs/spikes/M5-libero-tcl.md):
 *  - a section page per tool, titled `<chapter>.<n> SmartTime Tcl Commands` and so on;
 *  - a page per command, titled `<chapter>.<n>.<m> <name>` (SmartDebug one level deeper), with a
 *    syntax `<pre>` and an Arguments table whose first column is the parameter, and whose last
 *    column lists enumerated values as `<li>` items (`SYNTHESIZE`, or `TRUE - creates a backup`);
 *  - a "Command Tools" section with a page per `run_tool -name` tool (`PLACEROUTE`).
 * Section numbers change between releases, so sections are recognised by title.
 */

/** Section title → dialect. "tools" is the Command Tools list; null sections are skipped. */
export function sectionDialect(title: string): TclDialect | "tools" | null {
  const rules: Array<[RegExp, TclDialect | "tools"]> = [
    [/^Project Manager Tcl/i, "project"],
    [/^SmartDesign Tcl/i, "project"],
    [/^HDL Tcl/i, "project"],
    [/^MSS Tcl/i, "project"],
    [/^System Builder Tcl/i, "project"],
    [/^Programming and Configuration Tcl/i, "project"],
    [/^Command Tools$/i, "tools"],
    [/^SmartTime Tcl/i, "smarttime"],
    [/^SmartPower Tcl/i, "smartpower"],
    [/^FlashPro Express Tcl/i, "flashpro"],
    [/^SmartDebug Tcl/i, "smartdebug"],
    [/^Derive Constraints Tcl/i, "derive"],
  ];
  return rules.find(([re]) => re.test(title))?.[1] ?? null;
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#\d+|\w+);/g, (m, e: string) =>
      e.startsWith("#") ? String.fromCharCode(Number(e.slice(1))) : (ENTITIES[e] ?? m),
    )
    .replace(/\s+/g, " ")
    .trim();
}

export function pageTitle(html: string): string {
  return text(/<title>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "");
}

const VALUE = /^[A-Za-z0-9_.:]+$/;

/** The value(s) an enumeration item names: `SYNTHESIZE`, `TRUE | true | 1 - Enables ...` → TRUE, true, 1. */
export function itemValues(item: string): string[] {
  const head = item.split(/\s+[-–—:]\s+|\s*[—–]\s*|\s+\(/)[0]!.trim();
  const parts = head.split("|").map((p) => p.trim());
  return parts.every((p) => VALUE.test(p)) ? parts : [];
}

/** Flags in a syntax block, with whether each sits inside square brackets (optional). */
function syntaxFlags(syntax: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  let depth = 0;
  for (let i = 0; i < syntax.length; i++) {
    const c = syntax[i];
    if (c === "[") {
      depth++;
    } else if (c === "]") {
      depth = Math.max(0, depth - 1);
    } else if (c === "-" && /[\s[{]/.test(syntax[i - 1] ?? " ")) {
      const m = /^-([A-Za-z_]\w*)/.exec(syntax.slice(i));
      if (m) {
        if (!out.has(m[1]!)) {
          out.set(m[1]!, depth > 0);
        }
        i += m[0].length - 1;
      }
    }
  }
  return out;
}

interface ArgRow {
  name: string;
  type: string;
  values: string[];
}

function argumentRows(main: string): ArgRow[] {
  const rows: ArgRow[] = [];
  for (const t of main.matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const head = [...t[0].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((h) => text(h[1]!));
    if (!/^param/i.test(head[0] ?? "")) {
      continue;
    }
    for (const r of t[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...r[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]!);
      if (cells.length < 2) {
        continue;
      }
      const values = [...cells[cells.length - 1]!.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].flatMap((li) =>
        itemValues(text(li[1]!)),
      );
      rows.push({
        name: text(cells[0]!).replace(/^-/, "").split(/\s/)[0]!,
        type: cells.length > 2 ? text(cells[1]!) : "",
        values: [...new Set(values)],
      });
    }
  }
  return rows;
}

/** A command page's schema, or undefined if the page has no syntax block. */
export function parseCommandPage(name: string, html: string): TclCommand | undefined {
  const start = html.search(/<main[\s>]/i);
  const main = start >= 0 ? html.slice(start) : html;
  const pre = /<pre[^>]*>([\s\S]*?)<\/pre>/i.exec(main);
  if (!pre) {
    return undefined;
  }
  const syntax = text(pre[1]!);
  const inSyntax = syntaxFlags(syntax);
  const rows = argumentRows(main);
  const flags: TclFlag[] = [];
  const positional: string[] = [];
  for (const [flag, optional] of inSyntax) {
    // The table may name a parameter differently from its flag (configure_tool: tool_name / -name);
    // match by name, else take the row in the same position among flag rows.
    const row = rows.find((r) => r.name === flag);
    const switchOnly = row ? /^(none|—|-)?$/i.test(row.type) && row.type !== "" : false;
    const f: TclFlag = { name: flag, required: !optional, repeat: "once", takesValue: !switchOnly };
    if (row?.values.length) {
      f.values = row.values;
    } else if (row && /^bool/i.test(row.type)) {
      f.values = ["TRUE", "FALSE"];
    }
    flags.push(f);
  }
  for (const r of rows) {
    if (!inSyntax.has(r.name) && syntax.includes(r.name)) {
      positional.push(r.name);
    }
  }
  return { name, flags, ...(positional.length ? { positional } : {}) };
}

export interface HelpCommands {
  dialects: Partial<Record<TclDialect, DialectCommands>>;
  /** Tool names for `run_tool -name` and `configure_tool -name` (Command Tools section). */
  tools: string[];
}

/** Sorts help pages into dialects by their section titles. Pages are (title, html) pairs. */
export function readCommandPages(pages: ReadonlyArray<{ title: string; html: string }>): HelpCommands {
  const sectionTitle = /^(\d+)\.(\d+) (.+)$/;
  const commandTitle = /^(\d+)\.(\d+)(?:\.\d+)+ ([A-Za-z_][\w:]*)\*?$/;
  // The chapter is the one holding the Project Manager section.
  const sections = new Map<string, string>();
  for (const p of pages) {
    const m = sectionTitle.exec(p.title);
    if (m) {
      sections.set(`${m[1]}.${m[2]}`, m[3]!);
    }
  }
  const out: HelpCommands = { dialects: {}, tools: [] };
  for (const p of pages) {
    const m = commandTitle.exec(p.title);
    if (!m) {
      continue;
    }
    const dialect = sectionDialect(sections.get(`${m[1]}.${m[2]}`) ?? "");
    if (!dialect) {
      continue;
    }
    const name = m[3]!;
    if (dialect === "tools") {
      out.tools.push(name);
      continue;
    }
    const cmd = parseCommandPage(name, p.html);
    if (!cmd) {
      continue;
    }
    const d = (out.dialects[dialect] ??= {});
    // A command on two pages of one dialect (SmartPower lists one twice) keeps the richer one.
    if (!d[name] || d[name].flags.length < cmd.flags.length) {
      d[name] = cmd;
    }
  }
  out.tools.sort();
  return out;
}

/** Reads every page of the installed help (about 4,400 files; under a second). */
export async function readHelpCommands(helpDir: string): Promise<HelpCommands> {
  const files = (await fs.readdir(helpDir)).filter((f) => f.endsWith(".html"));
  const pages: Array<{ title: string; html: string }> = [];
  for (const f of files) {
    const html = await fs.readFile(path.join(helpDir, f), "utf8");
    const title = pageTitle(html.slice(0, 4096));
    if (/^\d+\.\d+/.test(title)) {
      pages.push({ title, html });
    }
  }
  return readCommandPages(pages);
}
