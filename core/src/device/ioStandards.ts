import { promises as fs } from "node:fs";
import * as path from "node:path";

/**
 * I/O standards per bank type and per bank voltage, read at run time from the user's
 * installed Libero help (the PDC `set_iobank` page: "set_iobank Standards", "-vcci Values",
 * "-vref Values" tables). Nothing from the help is stored in this repository (plan rule);
 * the parsed result is cached with the device database.
 *
 * Seen in 2026.1: Designer/doc/libero_help/<GUID>.html, title "10.1.3.1 set_iobank" in
 * "PDC Commands for PolarFire". Section numbers change between releases, so the page is
 * found by its tables, not its number.
 */

export interface IoStandardTables {
  /** Bank type (HSIO, GPIO) → standards. */
  byBankType: Record<string, string[]>;
  /** Bank voltage ("3.3V") → compatible standards. */
  byVcci: Record<string, string[]>;
  /** Reference voltage ("1.25V") → standards. */
  byVref: Record<string, string[]>;
  /** Help file the tables came from. */
  source: string;
}

interface HtmlTable {
  caption: string;
  rows: string[][];
}

function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export function htmlTables(html: string): HtmlTable[] {
  const tables: HtmlTable[] = [];
  for (const m of html.matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const t = m[0];
    const caption = text(/<caption[\s\S]*?<\/caption>/i.exec(t)?.[0] ?? "");
    const rows = [...t.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((r) =>
      [...r[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => text(c[1]!)),
    );
    tables.push({ caption, rows });
  }
  return tables;
}

const list = (s: string) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x.length > 0);

/** Key → standards from a two-column table, skipping its heading row. */
function mapOf(t: HtmlTable): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, v] of t.rows.slice(1)) {
    if (k && v !== undefined) {
      out[k] = [...new Set(list(v))];
    }
  }
  return out;
}

/** Tables from one help page, or undefined if it is not the set_iobank page. */
export function parseIoStandardPage(html: string, source = ""): IoStandardTables | undefined {
  const tables = htmlTables(html);
  const find = (re: RegExp) => tables.find((t) => re.test(t.caption));
  const types = find(/set_iobank Standards/i);
  const vcci = find(/-vcci Values/i);
  if (!types || !vcci) {
    return undefined;
  }
  const vref = find(/-vref Values/i);
  return {
    byBankType: mapOf(types),
    byVcci: mapOf(vcci),
    byVref: vref ? mapOf(vref) : {},
    source,
  };
}

/** The help folder of an install root (the folder holding LiberoConfig.txt). */
export function helpDirOf(installRoot: string): string {
  return path.join(installRoot, "Libero_SoC", "Designer", "doc", "libero_help");
}

/**
 * Searches the help folder for the set_iobank page whose bank types include `bankTypes`
 * (PolarFire: HSIO and GPIO). Undefined when no page matches.
 */
export async function readIoStandards(
  helpDir: string,
  bankTypes: string[] = ["HSIO", "GPIO"],
): Promise<IoStandardTables | undefined> {
  let names: string[];
  try {
    names = await fs.readdir(helpDir);
  } catch {
    return undefined;
  }
  for (const n of names) {
    if (!n.endsWith(".html")) {
      continue;
    }
    const p = path.join(helpDir, n);
    // Titles sit in the first lines; read the whole page only when the title matches.
    if (!/<title>[^<]*\bset_iobank<\/title>/.test(await head(p, 4096))) {
      continue;
    }
    const t = parseIoStandardPage(await fs.readFile(p, "utf8"), p);
    if (t && bankTypes.every((b) => b in t.byBankType)) {
      return t;
    }
  }
  return undefined;
}

async function head(file: string, bytes: number): Promise<string> {
  const h = await fs.open(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await h.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    await h.close();
  }
}

/**
 * Single-ended and differential use of each `-io_std` value, from the PDC `set_io` page's
 * table ("-io_std Value | I/O Standard", then "Single | Differential" with YES/NO cells).
 * Undefined when the page has no such table.
 */
export function parseIoStdKinds(
  html: string,
): Record<string, { single: boolean; differential: boolean }> | undefined {
  for (const t of htmlTables(html)) {
    if (!/^-io_std Value$/i.test(t.rows[0]?.[0] ?? "")) {
      continue;
    }
    const out: Record<string, { single: boolean; differential: boolean }> = {};
    for (const r of t.rows) {
      if (r.length === 3 && /^(YES|NO)$/i.test(r[1]!) && /^(YES|NO)$/i.test(r[2]!)) {
        out[r[0]!.toUpperCase()] = { single: /^YES$/i.test(r[1]!), differential: /^YES$/i.test(r[2]!) };
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return undefined;
}

/** Searches the help folder for the PolarFire `set_io` page's -io_std table. */
export async function readIoStdKinds(
  helpDir: string,
): Promise<Record<string, { single: boolean; differential: boolean }> | undefined> {
  let names: string[];
  try {
    names = await fs.readdir(helpDir);
  } catch {
    return undefined;
  }
  for (const n of names) {
    if (!n.endsWith(".html")) {
      continue;
    }
    const p = path.join(helpDir, n);
    if (!/<title>[^<]*\bset_io<\/title>/.test(await head(p, 4096))) {
      continue;
    }
    const kinds = parseIoStdKinds(await fs.readFile(p, "utf8"));
    if (kinds) {
      return kinds;
    }
  }
  return undefined;
}
