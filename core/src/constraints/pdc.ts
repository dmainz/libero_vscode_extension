import type { DeviceDatabase, DevicePin } from "../device/database";
import { allCommands, literalValue, tokenize, type TclCommandNode, type TclWord } from "../tcl/tokenizer";

/**
 * I/O constraints read from PDC text with the Tcl tokenizer, and the validation rules of plan M6:
 * duplicate pin, pin not in package, VCCI conflict within a bank (between outputs), differential port without a pair
 * partner, clock on a non-clock-capable pin (plus M3's bank-type I/O standard check). Device facts
 * come from the device database; nothing about a device is written here.
 */

/** A word's text and where it sits in its file. */
export interface Located {
  value: string;
  start: number;
  end: number;
}

export interface IoAssignment {
  file: string;
  /** 1-based line of the command. */
  line: number;
  port: Located;
  pin?: Located;
  ioStd?: Located;
  /** `-DIRECTION` as written (INPUT, OUTPUT, INOUT), lower case. */
  direction?: string;
  /** The whole command, for messages that are about the command. */
  command: { start: number; end: number };
}

export interface BankSetting {
  file: string;
  bank: Located;
  vcci?: Located;
}

export interface PdcModel {
  file: string;
  io: IoAssignment[];
  banks: BankSetting[];
}

/** `-flag value` pairs of a command, flags matched in any case (PDC writes -io_std and -IN_DELAY). */
function flagValues(c: TclCommandNode): Map<string, TclWord> {
  const out = new Map<string, TclWord>();
  const w = c.words;
  for (let i = 1; i < w.length; i++) {
    const v = literalValue(w[i]!);
    if (w[i]!.kind === "bare" && v && /^-[A-Za-z_]\w*$/.test(v)) {
      const next = w[i + 1];
      const nv = next && literalValue(next);
      if (next && !(next.kind === "bare" && nv && /^-[A-Za-z_]\w*$/.test(nv))) {
        out.set(v.slice(1).toLowerCase(), next);
        i++;
      }
    }
  }
  return out;
}

/** A literal word's value (braces and quotes removed) and its range; undefined when substituted. */
function located(w: TclWord | undefined): Located | undefined {
  const v = w && literalValue(w);
  if (!w || v === undefined) {
    return undefined;
  }
  const inner = w.kind === "bare" ? 0 : 1;
  const value = v.trim();
  return value ? { value, start: w.start + inner, end: w.end - (w.closed ? inner : 0) } : undefined;
}

export function readPdc(file: string, text: string): PdcModel {
  const model: PdcModel = { file, io: [], banks: [] };
  const lineAt = (offset: number) => text.slice(0, offset).split("\n").length;
  for (const c of allCommands(tokenize(text))) {
    const name = c.words[0] && literalValue(c.words[0]);
    if (name === "set_io") {
      const f = flagValues(c);
      // `set_io -port_name p ...`, or the positional form `set_io p ...`.
      const second = c.words[1];
      const positional = second && !(literalValue(second) ?? "-").startsWith("-") ? second : undefined;
      const port = located(f.get("port_name") ?? positional);
      if (!port) {
        continue;
      }
      model.io.push({
        file,
        line: lineAt(c.start),
        port,
        pin: located(f.get("pin_name")),
        ioStd: located(f.get("io_std") ?? f.get("iostd")),
        direction: located(f.get("direction"))?.value.toLowerCase(),
        command: { start: c.start, end: c.end },
      });
    } else if (name === "set_iobank") {
      const f = flagValues(c);
      const bank = located(f.get("bank_name"));
      if (bank) {
        model.banks.push({ file, bank, vcci: located(f.get("vcci")) });
      }
    }
  }
  return model;
}

/** Ports an SDC file declares as clocks: `create_clock ... [get_ports {clk}]`. */
export function sdcClockPorts(text: string): Set<string> {
  const out = new Set<string>();
  for (const c of allCommands(tokenize(text))) {
    if ((c.words[0] && literalValue(c.words[0])) !== "create_clock") {
      continue;
    }
    for (const w of c.words.slice(1)) {
      for (const n of w.nested) {
        if ((n.words[0] && literalValue(n.words[0])) !== "get_ports") {
          continue;
        }
        for (const a of n.words.slice(1)) {
          const v = literalValue(a);
          if (v && !v.startsWith("-")) {
            v.split(/\s+/)
              .filter((p) => p && !/[*?]/.test(p))
              .forEach((p) => out.add(p));
          }
        }
      }
    }
  }
  return out;
}

/** Single-ended and differential use of each -io_std value (help: set_io page). */
export type IoStdKinds = Record<string, { single: boolean; differential: boolean }>;

export type ConstraintRule =
  | "duplicate-pin"
  | "pin-not-in-package"
  | "not-user-io"
  | "iostd-bank-type"
  | "bank-not-found"
  | "vcci-conflict"
  | "diff-no-pair"
  | "diff-n-pin"
  | "diff-partner-used"
  | "clock-pin";

export interface ConstraintIssue {
  file: string;
  start: number;
  end: number;
  severity: "error" | "warning";
  rule: ConstraintRule;
  message: string;
}

export interface ConstraintInputs {
  pdc: PdcModel[];
  db: DeviceDatabase;
  ioStdKinds?: IoStdKinds;
  /** Ports the SDC files declare as clocks, with the file that says so. */
  clockPorts?: Map<string, string>;
  /** Port directions from the root module (bus bits by their bus name); -DIRECTION wins. */
  portDirections?: Map<string, string>;
}

/**
 * Whether a port drives its pin (output or inout): -DIRECTION, else the root module's port. Unknown
 * counts as not driving, so the bank-voltage rule never guesses.
 */
export function drivesPin(a: IoAssignment, portDirections?: Map<string, string>): boolean {
  const d =
    a.direction ??
    portDirections?.get(a.port.value) ??
    portDirections?.get(a.port.value.replace(/\[.*$/, ""));
  return d !== undefined && /^(output|inout)$/i.test(d);
}

const baseName = (f: string) => f.replace(/^.*[\\/]/, "");

const volts = (s: string) => Number.parseFloat(s.replace(/v$/i, ""));

/** Bank voltages (as the database keys them, "1.8V") at which a standard is available. */
function vcciOf(std: string, db: DeviceDatabase): string[] {
  const s = std.toUpperCase();
  return Object.entries(db.ioStandardsByVcci)
    .filter(([, list]) => list.includes(s))
    .map(([v]) => v);
}

export function checkConstraints(input: ConstraintInputs): ConstraintIssue[] {
  const { db } = input;
  const out: ConstraintIssue[] = [];
  const issue = (
    at: { file: string; start: number; end: number },
    rule: ConstraintRule,
    message: string,
    severity: "error" | "warning" = "error",
  ) => out.push({ file: at.file, start: at.start, end: at.end, rule, message, severity });
  const pins = new Map(db.pins.map((p) => [p.pin.toUpperCase(), p]));
  const banks = new Map(db.banks.map((b) => [b.name.toUpperCase(), b]));
  const where = `${db.key.die} ${db.key.package}`;
  const io = input.pdc.flatMap((m) => m.io);
  const bankSettings = input.pdc.flatMap((m) => m.banks);

  // Assignments that name a user I/O pin, with that pin.
  const placed: Array<{ a: IoAssignment; pin: DevicePin; at: Located & { file: string } }> = [];
  for (const a of io) {
    if (!a.pin) {
      continue;
    }
    const at = { ...a.pin, file: a.file };
    const p = pins.get(a.pin.value.toUpperCase());
    if (!p) {
      issue(at, "pin-not-in-package", `Pin ${a.pin.value} does not exist on ${where}.`);
      continue;
    }
    if (!p.ioType || !p.bank) {
      issue(at, "not-user-io", `Pin ${a.pin.value} is ${p.function}, not a user I/O.`);
      continue;
    }
    placed.push({ a, pin: p, at });
  }

  // Duplicate pin: two set_io commands on one pin.
  const byPin = new Map<string, typeof placed>();
  for (const x of placed) {
    const k = x.pin.pin.toUpperCase();
    byPin.set(k, [...(byPin.get(k) ?? []), x]);
  }
  const where_ = (a: IoAssignment) => `${baseName(a.file)}:${a.line}`;
  for (const list of byPin.values()) {
    if (list.length < 2) {
      continue;
    }
    for (const x of list) {
      const others = list.filter((y) => y !== x).map((y) => `port ${y.a.port.value} (${where_(y.a)})`);
      issue(x.at, "duplicate-pin", `Pin ${x.pin.pin} is also assigned to ${others.join(", ")}.`);
    }
  }

  // I/O standard available on the bank type.
  for (const x of placed) {
    const std = x.a.ioStd;
    const bank = banks.get(x.pin.bank!.toUpperCase());
    if (std && bank && bank.ioStandards.length > 0 && !bank.ioStandards.includes(std.value.toUpperCase())) {
      issue(
        { ...std, file: x.a.file },
        "iostd-bank-type",
        `${std.value} is not available on ${bank.type} bank ${bank.name} (pin ${x.pin.pin}).`,
      );
    }
  }

  // set_iobank on a bank the package has.
  for (const b of bankSettings) {
    if (!banks.has(b.bank.value.toUpperCase())) {
      issue(
        { ...b.bank, file: b.file },
        "bank-not-found",
        `Bank ${b.bank.value} does not exist on ${where}.`,
      );
    }
  }

  // VCCI conflict within a bank: the ports that drive their pins (outputs, inouts) must all work at
  // one bank voltage. Inputs are left out: PolarFire GPIO banks accept inputs of other voltages, and
  // differential receivers do not depend on the bank voltage (Microchip KB articles; spike notes).
  const vcciTable = Object.keys(db.ioStandardsByVcci).length > 0;
  if (vcciTable) {
    const fixed = new Map<string, BankSetting>();
    for (const b of bankSettings) {
      if (b.vcci) {
        fixed.set(b.bank.value.toUpperCase(), b);
      }
    }
    const firstInBank = new Map<string, { x: (typeof placed)[number]; v: string[] }>();
    for (const x of placed) {
      const std = x.a.ioStd;
      if (!std || !drivesPin(x.a, input.portDirections)) {
        continue;
      }
      const v = vcciOf(std.value, db);
      if (v.length === 0) {
        continue;
      }
      const bankKey = x.pin.bank!.toUpperCase();
      const at = { ...std, file: x.a.file };
      const set = fixed.get(bankKey);
      if (set?.vcci) {
        const want = volts(set.vcci.value);
        if (!v.some((k) => Math.abs(volts(k) - want) < 1e-6)) {
          issue(
            at,
            "vcci-conflict",
            `${std.value} output needs VCCI ${v.join(" or ")}, but ${x.pin.bank} is set to ${set.vcci.value} V (set_iobank).`,
          );
        }
        continue;
      }
      const first = firstInBank.get(bankKey);
      if (!first) {
        firstInBank.set(bankKey, { x, v });
        continue;
      }
      const common = first.v.filter((k) => v.includes(k));
      if (common.length === 0) {
        issue(
          at,
          "vcci-conflict",
          `${std.value} output needs VCCI ${v.join(" or ")}, but output ${first.x.a.port.value} (${first.x.a.ioStd!.value}) in the same bank (${x.pin.bank}) needs ${first.v.join(" or ")}.`,
        );
      } else {
        first.v = common;
      }
    }
  }

  // Differential standards: on the P pin of a pair, with the N pin left free.
  if (input.ioStdKinds) {
    const pairOf = new Map(db.pairs.map((p) => [p.id, p]));
    for (const x of placed) {
      const std = x.a.ioStd;
      const kind = std && input.ioStdKinds[std.value.toUpperCase()];
      if (!std || !kind || !kind.differential || kind.single) {
        continue;
      }
      const at = { ...x.at };
      const pair = x.pin.pair ? pairOf.get(x.pin.pair) : undefined;
      if (!pair) {
        issue(
          at,
          "diff-no-pair",
          `${std.value} is differential, but pin ${x.pin.pin} is not in a differential pair.`,
        );
        continue;
      }
      if (x.pin.polarity === "N") {
        issue(
          at,
          "diff-n-pin",
          `${std.value} is differential: assign port ${x.a.port.value} to the P pin ${pair.p}, not ${pair.n}.`,
        );
        continue;
      }
      const partner = byPin.get(pair.n.toUpperCase());
      if (partner?.length) {
        issue(
          at,
          "diff-partner-used",
          `${std.value} uses pin ${pair.n} as the N side of ${x.pin.pin}, but ${pair.n} is assigned to port ${partner[0]!.a.port.value}.`,
        );
      }
    }
  }

  // Clocks on clock-capable pins.
  if (input.clockPorts) {
    for (const x of placed) {
      const sdc = input.clockPorts.get(x.a.port.value);
      if (sdc !== undefined && x.pin.clockRoles.length === 0) {
        issue(
          x.at,
          "clock-pin",
          `Port ${x.a.port.value} is a clock (create_clock in ${baseName(sdc)}), but pin ${x.pin.pin} is not a clock input.`,
          "warning",
        );
      }
    }
  }
  return out;
}
