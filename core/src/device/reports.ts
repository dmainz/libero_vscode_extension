/**
 * Parsers for Libero's pin and bank reports (`export_pin_reports`, 2026.1). See
 * docs/spikes/M3-device-data.md.
 *
 *  - <design>_pinrpt_boardlayout.csv: every package pin. Lines 1-3 "Device Selection" header,
 *    line 4 "Pin Report", line 5 column names, then one row per pin; a legend follows after a
 *    blank line.
 *  - <design>_bankrpt.rpt: text tables; "I/O Bank Resource Usage" gives each bank's type and
 *    single/differential totals.
 */

export interface ReportHeader {
  release: string;
  version: string;
  family: string;
  die: string;
  package: string;
}

export interface ReportPin {
  pin: string;
  /** "---" in the report becomes undefined. */
  port?: string;
  /** e.g. GPIO173PB1/CLKIN_S_3/CCC_SW_CLKIN_S_3, VSS, NC. */
  function: string;
  /** e.g. Bank1; undefined for power and NC pins. */
  bank?: string;
  /** Unassigned, Assigned, Reserved, ... */
  state: string;
  ioStandard?: string;
  direction?: string;
}

export interface PinReport {
  header: ReportHeader;
  pins: ReportPin[];
}

export class ReportParseError extends Error {}

/** RFC 4180-style split of one CSV line (quotes, doubled quotes). */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        cur += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out;
}

const dash = (v: string | undefined) => (v === undefined || v === "---" || v === "" ? undefined : v);

export function parseBoardLayoutCsv(text: string): PinReport {
  const lines = text.split(/\r?\n/);
  const headIdx = lines.findIndex((l) => l.startsWith("Report Version,"));
  const colIdx = lines.findIndex((l) => l.startsWith("Pin,Port,Function,"));
  if (headIdx < 0 || colIdx < 0) {
    throw new ReportParseError("Not a Libero board-layout pin report (header or column line missing).");
  }
  const hk = splitCsvLine(lines[headIdx]!);
  const hv = splitCsvLine(lines[headIdx + 1] ?? "");
  const h = (k: string) => hv[hk.indexOf(k)] ?? "";
  const header: ReportHeader = {
    release: h("Release"),
    version: h("Version"),
    family: h("Family"),
    die: h("Die"),
    package: h("Package"),
  };
  const cols = splitCsvLine(lines[colIdx]!);
  const at = (name: string) => cols.indexOf(name);
  const iPin = at("Pin");
  const iPort = at("Port");
  const iFn = at("Function");
  const iBank = at("Bank");
  const iState = at("State");
  const iStd = at("I/O Std");
  const iDir = at("Direction");
  const pins: ReportPin[] = [];
  for (let i = colIdx + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "") {
      break; // legend follows
    }
    const c = splitCsvLine(line);
    const pin = c[iPin]?.trim();
    if (!pin) {
      continue;
    }
    pins.push({
      pin,
      port: dash(c[iPort]),
      function: (c[iFn] ?? "").trim(),
      bank: dash(c[iBank]),
      state: (c[iState] ?? "").trim(),
      ioStandard: dash(c[iStd]),
      direction: dash(c[iDir]),
    });
  }
  if (pins.length === 0) {
    throw new ReportParseError("The pin report lists no pins.");
  }
  return { header, pins };
}

export interface ReportBank {
  /** e.g. Bank1 */
  name: string;
  /** e.g. GPIO, HSIO, MSS_IO, JTAG. */
  type: string;
  singleIoTotal: number;
  diffPairTotal: number;
  /** Bank voltage in the report's design, e.g. "1.80v"; undefined when N/A. */
  vddi?: string;
}

/** "I/O Bank Resource Usage" table of <design>_bankrpt.rpt. */
export function parseBankReport(text: string): ReportBank[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /I\/O Bank Resource Usage/.test(l));
  if (start < 0) {
    throw new ReportParseError("Not a Libero bank report (no I/O Bank Resource Usage table).");
  }
  const banks: ReportBank[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    const cells = line.split("|").map((s) => s.trim());
    if (/^Bank\d+$/.test(cells[0] ?? "")) {
      // Bank | Vddi | Vref | single used | single total | diff used | diff total | vref used | vref total | vref pins | type
      banks.push({
        name: cells[0]!,
        vddi: cells[1] && cells[1] !== "N/A" ? cells[1] : undefined,
        singleIoTotal: Number(cells[4]) || 0,
        diffPairTotal: Number(cells[6]) || 0,
        type: cells[10] ?? "",
      });
    } else if (banks.length > 0 && line.trim() === "") {
      break;
    }
  }
  if (banks.length === 0) {
    throw new ReportParseError("The bank report lists no banks.");
  }
  return banks;
}

export interface PinFunction {
  /** GPIO, HSIO, MSSIO, ... for user I/O; undefined otherwise. */
  ioType?: string;
  /** Pair index, e.g. 173 for GPIO173PB1. */
  pairIndex?: number;
  polarity?: "P" | "N";
  /** Bank number encoded in the name (B1 → 1). */
  bankNumber?: number;
  /** Extra roles after "/", e.g. CLKIN_S_3, CCC_SW_CLKIN_S_3, DQS. */
  roles: string[];
}

/**
 * Splits a PolarFire pin function name. Seen in 2026.1 reports: GPIO173PB1/CLKIN_S_3,
 * HSIO12NB0/DQS, MSSIO5B2. Names that do not match are returned with roles only.
 */
export function parsePinFunction(fn: string): PinFunction {
  const [main = "", ...roles] = fn.split("/");
  const m = /^([A-Z]+IO)(\d+)([PN])?B(\d+)$/.exec(main);
  if (!m) {
    return { roles };
  }
  return {
    ioType: m[1],
    pairIndex: Number(m[2]),
    polarity: m[3] as "P" | "N" | undefined,
    bankNumber: Number(m[4]),
    roles,
  };
}
