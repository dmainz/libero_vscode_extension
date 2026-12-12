import { promises as fs } from "node:fs";
import * as path from "node:path";
import type { Device } from "../project/model";
import type { IoStandardTables } from "./ioStandards";
import { parsePinFunction, type PinReport, type ReportBank } from "./reports";

/**
 * Device database (plan, M3): pins, banks, bank-to-pin map, I/O standards per bank voltage,
 * differential pairs and clock-capable pins for one (Libero version, family, die, package).
 * Built from Libero's own reports and the installed help; cached as JSON in the extension's
 * global storage. Never committed to the repository (plan rule: no generated device data).
 *
 * Not yet covered: fabric extents for regions (no batch report found; docs/spikes/M3-device-data.md).
 */

export const DEVICE_DB_SCHEMA = 1;

export interface DeviceKey {
  liberoVersion: string;
  family: string;
  die: string;
  package: string;
}

export interface DevicePin {
  pin: string;
  function: string;
  bank?: string;
  /** GPIO, HSIO, MSSIO, ... for user I/O. */
  ioType?: string;
  /** Pair id "<ioType><index>B<bank>" shared by the P and N pins, when the pin is in a pair. */
  pair?: string;
  polarity?: "P" | "N";
  /** Global clock input roles, e.g. CLKIN_S_3, CCC_SW_CLKIN_S_3. */
  clockRoles: string[];
  dqs: boolean;
}

export interface DeviceBank {
  name: string;
  type: string;
  singleIoTotal: number;
  diffPairTotal: number;
  pins: string[];
  /** I/O standards for this bank type, from the help; empty when unknown. */
  ioStandards: string[];
}

export interface DiffPair {
  id: string;
  p: string;
  n: string;
  bank?: string;
}

export interface DeviceDatabase {
  schema: number;
  key: DeviceKey;
  /** Names as Libero's reports print them (die MPFS250T for project die PA5SOC250T). */
  reportDevice: { family: string; die: string; package: string };
  pins: DevicePin[];
  banks: DeviceBank[];
  pairs: DiffPair[];
  /** Bank voltage → compatible standards; empty when the help could not be read. */
  ioStandardsByVcci: Record<string, string[]>;
  ioStandardsByVref: Record<string, string[]>;
  sources: { pinReport: string; bankReport: string; ioStandards?: string };
  builtAt: string;
}

export function deviceKey(liberoVersion: string, d: Device): DeviceKey {
  return { liberoVersion, family: d.family, die: d.die, package: d.package };
}

export function sameKey(a: DeviceKey, b: DeviceKey): boolean {
  return (
    a.liberoVersion === b.liberoVersion &&
    a.family === b.family &&
    a.die.toUpperCase() === b.die.toUpperCase() &&
    a.package.toUpperCase() === b.package.toUpperCase()
  );
}

export function buildDatabase(
  key: DeviceKey,
  pinReport: PinReport,
  banks: ReportBank[],
  io: IoStandardTables | undefined,
  sources: { pinReport: string; bankReport: string },
): DeviceDatabase {
  const pins: DevicePin[] = pinReport.pins.map((r) => {
    const f = parsePinFunction(r.function);
    return {
      pin: r.pin,
      function: r.function,
      bank: r.bank,
      ioType: f.ioType,
      pair:
        f.polarity && f.ioType && f.pairIndex !== undefined
          ? `${f.ioType}${f.pairIndex}B${f.bankNumber}`
          : undefined,
      polarity: f.polarity,
      clockRoles: f.roles.filter((x) => /CLKIN/.test(x)),
      dqs: f.roles.includes("DQS"),
    };
  });
  const byBank = new Map<string, string[]>();
  for (const p of pins) {
    if (p.bank) {
      byBank.set(p.bank, [...(byBank.get(p.bank) ?? []), p.pin]);
    }
  }
  const pairMap = new Map<string, Partial<DiffPair>>();
  for (const p of pins) {
    if (p.pair && p.polarity) {
      const e = pairMap.get(p.pair) ?? { id: p.pair, bank: p.bank };
      e[p.polarity === "P" ? "p" : "n"] = p.pin;
      pairMap.set(p.pair, e);
    }
  }
  const pairs = [...pairMap.values()].filter((e): e is DiffPair => !!e.p && !!e.n);
  return {
    schema: DEVICE_DB_SCHEMA,
    key,
    reportDevice: {
      family: pinReport.header.family,
      die: pinReport.header.die,
      package: pinReport.header.package,
    },
    pins,
    banks: banks.map((b) => ({
      name: b.name,
      type: b.type,
      singleIoTotal: b.singleIoTotal,
      diffPairTotal: b.diffPairTotal,
      pins: byBank.get(b.name) ?? [],
      ioStandards: io?.byBankType[b.type] ?? [],
    })),
    pairs,
    ioStandardsByVcci: io?.byVcci ?? {},
    ioStandardsByVref: io?.byVref ?? {},
    sources: { ...sources, ioStandards: io?.source },
    builtAt: new Date().toISOString(),
  };
}

/** Pins a user can place an I/O on (GPIO/HSIO/MSSIO ... in a bank). */
export function userIoPins(db: DeviceDatabase): DevicePin[] {
  return db.pins.filter((p) => p.ioType !== undefined && p.bank !== undefined);
}

/** JSON cache, one file per key, in a folder the caller owns (extension global storage). */
export class DeviceCache {
  constructor(readonly dir: string) {}

  fileFor(k: DeviceKey): string {
    const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_");
    return path.join(
      this.dir,
      `device-${safe(k.liberoVersion)}-${safe(k.family)}-${safe(k.die)}-${safe(k.package)}.json`,
    );
  }

  async get(k: DeviceKey): Promise<DeviceDatabase | undefined> {
    try {
      const db = JSON.parse(await fs.readFile(this.fileFor(k), "utf8")) as DeviceDatabase;
      return db.schema === DEVICE_DB_SCHEMA && sameKey(db.key, k) ? db : undefined;
    } catch {
      return undefined;
    }
  }

  async put(db: DeviceDatabase): Promise<string> {
    await fs.mkdir(this.dir, { recursive: true });
    const file = this.fileFor(db.key);
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(db), "utf8");
    await fs.rename(tmp, file);
    return file;
  }

  async delete(k: DeviceKey): Promise<void> {
    await fs.rm(this.fileFor(k), { force: true });
  }
}
