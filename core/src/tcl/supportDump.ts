import type { DialectCommands, FlagRepeat, TclCommand, TclFlag } from "./schema";

/**
 * Parser for the file Libero's `dump_tcl_support -file <path>` writes (undocumented; 2026.1).
 *
 * After a notation key, one command per entry, continued onto the next line by a trailing `\`:
 *   run_tool -name "tool name" [-script "script to execute"] [-defvar "user def variables"]*
 *   check_hdl -file "file"
 *   associate_stimulus [-file "file"]* [-mode "new | add | remove"] -module "module"
 * `-p "x"` is required, `[-p "x"]` optional, `]*` repeatable, `]+` at least one, and a value
 * `"[x]+"` is a list. A value of `"A | B"` whose parts are all words is an enumeration; anything
 * else is a placeholder and is not kept.
 */

const FLAG = /^\s*(\[?)-([A-Za-z_]\w*)(?:\s+"([^"]*)")?(\]?)([*+]?)/;
const ENUM_WORD = /^[A-Za-z0-9_.:]+$/;

/** Joins `\`-continued lines and drops the notation key and blank lines. */
function entries(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!cur && (!line.trim() || /^\s/.test(line) || line.endsWith(":"))) {
      // Blank, the notation key ("Syntax:" and its indented lines), or a stray continuation.
      continue;
    }
    cur = cur ? `${cur} ${line.trim()}` : line;
    if (cur.endsWith("\\")) {
      cur = cur.slice(0, -1).trimEnd();
      continue;
    }
    out.push(cur);
    cur = "";
  }
  if (cur) {
    out.push(cur);
  }
  return out;
}

function enumValues(placeholder: string): string[] | undefined {
  const parts = placeholder.split("|").map((p) => p.trim());
  return parts.length > 1 && parts.every((p) => ENUM_WORD.test(p)) ? parts : undefined;
}

/** One entry, or undefined if it does not follow the notation. */
export function parseSupportEntry(entry: string): TclCommand | undefined {
  const m = /^([A-Za-z_][\w:]*)(.*)$/.exec(entry.trim());
  if (!m) {
    return undefined;
  }
  const flags: TclFlag[] = [];
  let rest = m[2]!;
  while (rest.trim()) {
    const f = FLAG.exec(rest);
    if (!f || Boolean(f[1]) !== Boolean(f[4])) {
      return undefined;
    }
    const optional = f[1] === "[";
    const suffix = f[5];
    const repeat: FlagRepeat = suffix === "*" ? "many" : suffix === "+" ? "atLeastOne" : "once";
    const value = f[3];
    const flag: TclFlag = {
      name: f[2]!,
      required: !optional || suffix === "+",
      repeat,
      takesValue: value !== undefined,
    };
    if (value !== undefined) {
      const list = /^\[.*\]\+$/.exec(value.trim());
      if (list) {
        flag.list = true;
      }
      const values = enumValues(value);
      if (values) {
        flag.values = values;
      }
    }
    // A flag listed twice (the dump repeats some) keeps its first form.
    if (!flags.some((x) => x.name === flag.name)) {
      flags.push(flag);
    }
    rest = rest.slice(f[0].length);
  }
  return { name: m[1]!, flags };
}

/** All commands in a dump; a command listed twice keeps its first entry. */
export function parseSupportDump(text: string): DialectCommands {
  const out: DialectCommands = {};
  for (const e of entries(text)) {
    const c = parseSupportEntry(e);
    if (c && !out[c.name]) {
      out[c.name] = c;
    }
  }
  return out;
}
