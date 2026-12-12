import type { DeviceDatabase } from "./database";

/**
 * Checks I/O constraints (PDC `set_io`, `set_iobank`) against a device database: used when
 * the project's device changes, to list the constraints that no longer fit (plan, M3).
 * Full PDC validation is M6; this covers pins, banks and bank-type I/O standards.
 */

export interface FitIssue {
  file: string;
  /** 1-based line of the command. */
  line: number;
  command: string;
  message: string;
}

export interface PdcCommand {
  name: string;
  /** -flag → value (last one wins). */
  args: Map<string, string>;
  line: number;
}

/**
 * Splits PDC text into commands: `#` comments, `\` line continuations, `;`, braces and
 * double quotes. Enough for set_io / set_iobank lines; not a Tcl interpreter.
 */
export function parsePdcCommands(text: string): PdcCommand[] {
  const out: PdcCommand[] = [];
  const lines = text.split(/\r?\n/);
  let buf = "";
  let start = 0;
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i]!;
    if (buf === "") {
      start = i + 1;
      if (/^\s*#/.test(l)) {
        continue;
      }
    }
    const cont = /\\\s*$/.test(l);
    if (cont) {
      l = l.replace(/\\\s*$/, " ");
    }
    buf += l + " ";
    if (cont) {
      continue;
    }
    for (const part of buf.split(";")) {
      const words = tokenize(part);
      if (words.length > 0) {
        const args = new Map<string, string>();
        for (let k = 1; k < words.length; k++) {
          const w = words[k]!;
          if (w.startsWith("-") && k + 1 < words.length && !words[k + 1]!.startsWith("-")) {
            args.set(w.slice(1).toLowerCase(), words[++k]!);
          } else if (w.startsWith("-")) {
            args.set(w.slice(1).toLowerCase(), "");
          }
        }
        out.push({ name: words[0]!, args, line: start });
      }
    }
    buf = "";
  }
  return out;
}

function tokenize(s: string): string[] {
  const words: string[] = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i]!)) {
      i++;
    }
    if (i >= s.length) {
      break;
    }
    if (s[i] === "#" && words.length === 0) {
      break;
    }
    if (s[i] === "{") {
      let depth = 1;
      let j = i + 1;
      while (j < s.length && depth > 0) {
        if (s[j] === "{") {
          depth++;
        } else if (s[j] === "}") {
          depth--;
        }
        j++;
      }
      words.push(s.slice(i + 1, j - 1));
      i = j;
    } else if (s[i] === '"') {
      const j = s.indexOf('"', i + 1);
      const end = j < 0 ? s.length : j;
      words.push(s.slice(i + 1, end));
      i = end + 1;
    } else {
      let j = i;
      while (j < s.length && !/\s/.test(s[j]!)) {
        j++;
      }
      words.push(s.slice(i, j));
      i = j;
    }
  }
  return words;
}

export function checkIoConstraints(file: string, text: string, db: DeviceDatabase): FitIssue[] {
  const issues: FitIssue[] = [];
  const pins = new Map(db.pins.map((p) => [p.pin.toUpperCase(), p]));
  const banks = new Map(db.banks.map((b) => [b.name.toUpperCase(), b]));
  const where = `${db.key.die} ${db.key.package}`;
  for (const c of parsePdcCommands(text)) {
    const issue = (message: string) => issues.push({ file, line: c.line, command: c.name, message });
    if (c.name === "set_io") {
      const pinNames = (c.args.get("pin_name") ?? "").split(/\s+/).filter(Boolean);
      const std = c.args.get("io_std");
      for (const name of pinNames) {
        const p = pins.get(name.toUpperCase());
        if (!p) {
          issue(`Pin ${name} does not exist on ${where}.`);
          continue;
        }
        if (!p.ioType || !p.bank) {
          issue(`Pin ${name} is ${p.function}, not a user I/O.`);
          continue;
        }
        const bank = banks.get(p.bank.toUpperCase());
        if (std && bank && bank.ioStandards.length > 0 && !bank.ioStandards.includes(std.toUpperCase())) {
          issue(`${std} is not available on ${bank.type} bank ${bank.name} (pin ${name}).`);
        }
      }
    } else if (c.name === "set_iobank") {
      const b = c.args.get("bank_name");
      if (b && !banks.has(b.toUpperCase())) {
        issue(`Bank ${b} does not exist on ${where}.`);
      }
    }
  }
  return issues;
}
