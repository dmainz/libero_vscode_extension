import { promises as fs } from "node:fs";
import * as path from "node:path";

/**
 * The parts a new project can target, read from the user's Libero install at run time
 * (M9 spike, 2026.1, docs/spikes/M9-new-projects.md):
 *  - Designer/data/sprp/<family>_pTab_sprp.csv lists every orderable part: part number, family,
 *    die, package, speed grade, range and license tier. new_project accepts these names
 *    (MPFS250T, FCVG484) and stores Libero's internal ones (PA5SOC250T, fcvg484).
 *  - Designer/data/sysvr.def maps the names (`data <die>_INT '<internal die>'`) and lists core
 *    voltages per die or family (`data ALL_<code>_VOLTAGES '1.0 1.05'`). new_project does not
 *    check -die_voltage, so the picker offers only these values.
 *  - Libero refuses parts above the license's tier with "Unable to select die"; the tier is
 *    shown so the user knows why.
 */

export interface CatalogPart {
  part: string;
  family: string;
  die: string;
  package: string;
  speed: string;
  range: string;
  /** License tier the part needs, as the part table writes it (Base, Vista, Summit). */
  license: string;
  /** Core voltage, when the table has the column (SmartFusion2, IGLOO2, RTG4). */
  coreVoltage?: string;
  /** Resource columns as written (4LUT, DFF, User I/Os, ...). */
  resources: Record<string, string>;
}

export interface DeviceCatalog {
  parts: CatalogPart[];
  /** `data NAME 'value'` entries of sysvr.def (simple values only). */
  defs: Map<string, string>;
}

/** Families the extension creates projects for; the part tables also list older families. */
export const NEW_PROJECT_FAMILIES = ["PolarFire", "PolarFireSoC", "SmartFusion2", "IGLOO2", "RTG4"] as const;

/** Column names; the tables of different families spell some of them differently. */
const COLUMNS = {
  part: ["Part Number"],
  family: ["Family"],
  die: ["Die"],
  package: ["Package"],
  speed: ["Speed Grades", "Speed Grade"],
  range: ["Range"],
  license: ["License"],
  coreVoltage: ["Core Voltage"],
} as const;
const FIXED_COLUMNS: string[] = Object.values(COLUMNS).flat();

/** Parses one part table; blank rows (between dies) are skipped. */
export function parsePartTable(text: string): CatalogPart[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const header = lines
    .shift()
    ?.split(",")
    .map((h) => h.trim());
  if (!header) {
    return [];
  }
  const col = (names: readonly string[]) => header.findIndex((h) => names.includes(h));
  const iPart = col(COLUMNS.part);
  const iFam = col(COLUMNS.family);
  const iDie = col(COLUMNS.die);
  const iPkg = col(COLUMNS.package);
  const iSpeed = col(COLUMNS.speed);
  const iRange = col(COLUMNS.range);
  const iLic = col(COLUMNS.license);
  const iVolt = col(COLUMNS.coreVoltage);
  if ([iPart, iFam, iDie, iPkg, iSpeed, iRange].some((i) => i < 0)) {
    return [];
  }
  const parts: CatalogPart[] = [];
  for (const line of lines) {
    const cells = line.split(",").map((c) => c.trim());
    if (!cells[iPart] || !cells[iDie]) {
      continue;
    }
    const resources: Record<string, string> = {};
    header.forEach((h, i) => {
      if (!FIXED_COLUMNS.includes(h) && cells[i]) {
        resources[h] = cells[i]!;
      }
    });
    parts.push({
      part: cells[iPart]!,
      family: cells[iFam] ?? "",
      die: cells[iDie]!,
      package: cells[iPkg] ?? "",
      speed: cells[iSpeed] ?? "",
      range: cells[iRange] ?? "",
      license: iLic >= 0 ? (cells[iLic] ?? "") : "",
      ...(iVolt >= 0 && cells[iVolt] ? { coreVoltage: cells[iVolt] } : {}),
      resources,
    });
  }
  return parts;
}

const DEF_LINE = /^data\s+'?([A-Za-z0-9_.~+\-[\]%]+)'?\s+'([^']*)'/;

/** Reads `data NAME 'value'` lines; later lines replace earlier ones, as OVERRIDE does. */
export function parseSysDefs(text: string): Map<string, string> {
  const defs = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = DEF_LINE.exec(line);
    if (m) {
      defs.set(m[1]!, m[2]!);
    }
  }
  return defs;
}

/**
 * Where the part tables and sysvr.def live. The install root (the folder holding
 * LiberoConfig.txt) keeps them under Libero_SoC/Designer/data; older or flattened
 * layouts have Designer/data directly below the root.
 */
export function catalogFiles(installRoot: string): { partDir: string; defs: string }[] {
  return [path.join(installRoot, "Libero_SoC"), installRoot].map((base) => {
    const data = path.join(base, "Designer", "data");
    return { partDir: path.join(data, "sprp"), defs: path.join(data, "sysvr.def") };
  });
}

/** Reads every part table and sysvr.def; keeps the families in NEW_PROJECT_FAMILIES. */
export async function readCatalog(installRoot: string): Promise<DeviceCatalog> {
  const candidates = catalogFiles(installRoot);
  let files: { partDir: string; defs: string } | undefined;
  let names: string[] = [];
  for (const c of candidates) {
    try {
      names = (await fs.readdir(c.partDir)).filter((n) => n.endsWith("_pTab_sprp.csv")).sort();
      files = c;
      break;
    } catch {
      // Try the next layout.
    }
  }
  if (!files) {
    throw new Error(`no part tables in ${candidates.map((c) => c.partDir).join(" or ")}`);
  }
  const parts: CatalogPart[] = [];
  for (const n of names) {
    parts.push(...parsePartTable(await fs.readFile(path.join(files.partDir, n), "utf8")));
  }
  let defs = new Map<string, string>();
  try {
    defs = parseSysDefs(await fs.readFile(files.defs, "utf8"));
  } catch {
    // Without sysvr.def the picker offers no voltage choice and Libero uses its default.
  }
  const families = new Set<string>(NEW_PROJECT_FAMILIES);
  return { parts: parts.filter((p) => families.has(p.family)), defs };
}

/** A partial device choice, filled in order: family, die, package, speed, range. */
export interface PartQuery {
  family?: string;
  die?: string;
  package?: string;
  speed?: string;
  range?: string;
}

export function matchingParts(catalog: DeviceCatalog, q: PartQuery): CatalogPart[] {
  return catalog.parts.filter(
    (p) =>
      (!q.family || p.family === q.family) &&
      (!q.die || p.die === q.die) &&
      (!q.package || sameName(p.package, q.package)) &&
      (!q.speed || p.speed === q.speed) &&
      (!q.range || p.range === q.range),
  );
}

/** Distinct values of one field among the parts that match the query, in table order. */
export function choicesFor(
  catalog: DeviceCatalog,
  field: "family" | "die" | "package" | "speed" | "range",
  q: PartQuery,
): string[] {
  const seen = new Set<string>();
  for (const p of matchingParts(catalog, q)) {
    seen.add(p[field]);
  }
  return [...seen];
}

/** Libero's internal name of a die (MPFS250T → PA5SOC250T), when sysvr.def has it. */
export function internalDie(catalog: DeviceCatalog, die: string): string | undefined {
  return catalog.defs.get(`${die}_INT`);
}

/** The die name a part table uses for an internal one (PA5SOC250T → MPFS250T). */
export function externalDie(catalog: DeviceCatalog, die: string): string {
  return catalog.defs.get(`${die}_EXT`) ?? die;
}

/** Family code of an internal die: PA5SOC250T → PA5SOC, PA4MGL5000 → PA4MGL. */
export function familyCode(internal: string): string | undefined {
  return /^(PA\d[A-Z]*?)\d/.exec(internal)?.[1];
}

/**
 * Core voltages for a die and range. Libero's own lookup (ALL_VOLTAGES in sysvr.def) tries the
 * die, then the family; values may hold `{NAME}|fallback` alternatives and `%VAR%` references.
 * This follows the same order with the variables the picker knows; anything it cannot resolve
 * gives an empty list, and the project then gets Libero's default.
 */
export function voltagesFor(catalog: DeviceCatalog, die: string, range: string): string[] {
  const listed = choicesOf(matchingParts(catalog, { die, range }).map((p) => p.coreVoltage ?? ""));
  if (listed.length > 0) {
    return listed;
  }
  const internal = internalDie(catalog, die) ?? die;
  const code = familyCode(internal);
  const vars: Record<string, string> = { QDIE: internal, QTEMPR: range, ...(code ? { QFAM: code } : {}) };
  const names = [
    `ALL_${internal}_VOLTAGES`,
    ...(code ? [`ALL_${code}_VOLTAGES_${range}`, `ALL_${code}_VOLTAGES`] : []),
  ];
  for (const name of names) {
    const v = resolveDef(catalog.defs, name, vars, 0);
    if (v) {
      return v.split(/\s+/).filter((x) => /^\d+(\.\d+)?$/.test(x));
    }
  }
  return [];
}

function resolveDef(
  defs: Map<string, string>,
  name: string,
  vars: Record<string, string>,
  depth: number,
): string | undefined {
  const raw = defs.get(name);
  if (raw === undefined || depth > 8) {
    return undefined;
  }
  for (const alt of raw.split("|")) {
    const ref = /^\{(.+)\}$/.exec(alt.trim());
    if (ref) {
      const target = substitute(ref[1]!, vars);
      const v = target === undefined ? undefined : resolveDef(defs, target, vars, depth + 1);
      if (v) {
        return v;
      }
      continue;
    }
    const whole = /^%([A-Z0-9_]+)%$/.exec(alt.trim());
    if (whole) {
      const v = resolveDef(defs, whole[1]!, vars, depth + 1);
      if (v) {
        return v;
      }
      continue;
    }
    const value = substitute(alt, vars);
    if (value !== undefined && value.trim() !== "") {
      return value.trim();
    }
  }
  return undefined;
}

/** Replaces %VAR% and [%VAR%] with known variables; undefined when one is unknown. */
function substitute(text: string, vars: Record<string, string>): string | undefined {
  let unknown = false;
  const out = text.replace(/\[?%([A-Z0-9_]+)%\]?/g, (_m, v: string) => {
    if (v in vars) {
      return vars[v]!;
    }
    unknown = true;
    return "";
  });
  return unknown ? undefined : out;
}

function choicesOf(values: string[]): string[] {
  return [...new Set(values.filter((v) => v !== ""))];
}

function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** One line describing a part's size, from the table's resource columns. */
export function partSummary(p: CatalogPart): string {
  const r = p.resources;
  const bits = [
    r["4LUT"] ? `${Number(r["4LUT"]).toLocaleString("en-US")} LUTs` : "",
    r["User I/Os"] ? `${r["User I/Os"]} I/Os` : "",
    r["Transceiver Lanes"] && r["Transceiver Lanes"] !== "0" ? `${r["Transceiver Lanes"]} transceivers` : "",
  ];
  return bits.filter(Boolean).join(", ");
}
