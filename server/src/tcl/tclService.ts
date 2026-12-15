import {
  CompletionItemKind,
  DiagnosticSeverity,
  MarkupKind,
  type CompletionItem,
  type Diagnostic,
  type Hover,
} from "vscode-languageserver";
import type { TextDocument } from "vscode-languageserver-textdocument";
import {
  TCL_DIALECTS,
  type DialectCommands,
  type TclCommand,
  type TclDialect,
  type TclFlag,
  type TclSchema,
} from "@libero/core";
import { allCommands, literalValue, tokenize, type TclCommandNode, type TclWord } from "@libero/core";

/** Tcl 8.6 built-in commands: valid in every dialect, never reported as unknown. */
export const TCL_BUILTINS: ReadonlySet<string> = new Set(
  (
    "after append apply array binary break case catch cd chan clock close concat continue coroutine dict " +
    "encoding eof error eval exec exit expr fblocked fconfigure fcopy file fileevent flush for foreach " +
    "format gets glob global history if incr info interp join lappend lassign lindex linsert list llength " +
    "lmap load lrange lrepeat lreplace lreverse lsearch lset lsort namespace open package pid proc puts pwd " +
    "read regexp regsub rename return scan seek set socket source split string subst switch tailcall tell " +
    "throw time trace try unknown unload unset update uplevel upvar variable vwait while yield yieldto zlib " +
    "auto_execok auto_import auto_load auto_load_index auto_qualify parray tclLog"
  ).split(" "),
);

export const DIALECT_LABEL: Record<TclDialect, string> = {
  project: "Libero project",
  flashpro: "FlashPro Express",
  smarttime: "SmartTime",
  smartpower: "SmartPower",
  smartdebug: "SmartDebug",
  derive: "Derive Constraints",
  pdc: "PDC",
  sdc: "SDC",
};

export type DialectSource = "pragma" | "inferred" | "extension";

export interface FileDialect {
  dialect: TclDialect | undefined;
  source?: DialectSource;
}

const PRAGMA = /^\s*#\s*libero-tcl\s*:\s*([A-Za-z]+)/;

/** `# libero-tcl: <dialect>` in the first five lines; `plain` (or `none`) turns Libero checks off. */
export function pragmaDialect(text: string): TclDialect | "plain" | undefined {
  for (const line of text.split(/\r?\n/, 5)) {
    const m = PRAGMA.exec(line);
    if (m) {
      const d = m[1]!.toLowerCase();
      if (d === "plain" || d === "none") {
        return "plain";
      }
      return (TCL_DIALECTS as readonly string[]).includes(d) ? (d as TclDialect) : undefined;
    }
  }
  return undefined;
}

/**
 * The file's dialect: the pragma, else the one dialect whose own commands (not shared with another
 * dialect) the file uses; ambiguous or no evidence → plain Tcl.
 */
export function detectDialect(text: string, schema: TclSchema | undefined): FileDialect {
  const pragma = pragmaDialect(text);
  if (pragma === "plain") {
    return { dialect: undefined };
  }
  if (pragma) {
    return { dialect: pragma, source: "pragma" };
  }
  if (!schema) {
    return { dialect: undefined };
  }
  const used = new Set<string>();
  for (const c of allCommands(tokenize(text))) {
    const name = c.words[0] && literalValue(c.words[0]);
    if (name && !TCL_BUILTINS.has(name)) {
      used.add(name);
    }
  }
  const owners = new Map<string, TclDialect[]>();
  for (const d of TCL_DIALECTS) {
    for (const name of Object.keys(schema.dialects[d] ?? {})) {
      owners.set(name, [...(owners.get(name) ?? []), d]);
    }
  }
  const hits = new Map<TclDialect, number>();
  for (const name of used) {
    const o = owners.get(name);
    if (o?.length === 1) {
      hits.set(o[0]!, (hits.get(o[0]!) ?? 0) + 1);
    }
  }
  return hits.size === 1 ? { dialect: [...hits.keys()][0], source: "inferred" } : { dialect: undefined };
}

/** Libero writes its own run_*.tcl scripts into these project folders; they are not checked. */
export function isGeneratedScript(file: string, projectDir: string | undefined): boolean {
  if (!projectDir) {
    return false;
  }
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const f = norm(file);
  const root = `${norm(projectDir)}/`;
  if (!f.startsWith(root)) {
    return false;
  }
  const rel = f.slice(root.length);
  return (
    /^(designer|synthesis|simulation|component|smartgen|tooldata)\//.test(rel) ||
    /(^|\/)run_[^/]*\.tcl$/.test(rel)
  );
}

/** Tcl's boolean spellings; Libero's own exported scripts write `-do_backup_on_convert 1`. */
const TCL_BOOLEANS: ReadonlySet<string> = new Set(["1", "0", "true", "false", "yes", "no", "on", "off"]);

function isBooleanFlag(f: TclFlag): boolean {
  return f.values !== undefined && f.values.every((v) => TCL_BOOLEANS.has(v.toLowerCase()));
}

function isFlagWord(w: TclWord): boolean {
  const v = literalValue(w);
  return w.kind === "bare" && v !== undefined && /^-[A-Za-z_]\w*$/.test(v);
}

/** `-name <A|B> [-script <…>] [-defvar <…>]*`, from the schema only. */
export function signature(cmd: TclCommand): string {
  const parts = [cmd.name];
  for (const f of cmd.flags) {
    let s = `-${f.name}`;
    if (f.takesValue) {
      s += f.values
        ? ` ${f.values.length <= 6 ? f.values.join("|") : `${f.values.slice(0, 5).join("|")}|…`}`
        : " …";
    }
    if (!f.required) {
      s = `[${s}]`;
    }
    if (f.repeat === "many") {
      s += "*";
    } else if (f.repeat === "atLeastOne") {
      s += "+";
    }
    parts.push(s);
  }
  for (const p of cmd.positional ?? []) {
    parts.push(p);
  }
  return parts.join(" ");
}

/** Edit distance counting a swap of two neighbouring letters as one edit (nmae → name). */
function distance(a: string, b: string): number {
  const rows: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, rows[i - 2]![j - 2]! + 1);
      }
      rows[i]![j] = v;
    }
  }
  return rows[a.length]![b.length]!;
}

function closest(name: string, options: string[]): string | undefined {
  let best: string | undefined;
  let bestD = Infinity;
  for (const o of options) {
    const dd = distance(name.toLowerCase(), o.toLowerCase());
    if (dd < bestD) {
      bestD = dd;
      best = o;
    }
  }
  return best !== undefined && bestD <= Math.max(1, Math.floor(name.length / 3)) ? best : undefined;
}

/** Procs the file defines itself (`proc name ...`): never unknown. */
function fileProcs(cmds: TclCommandNode[]): Set<string> {
  const out = new Set<string>();
  for (const c of cmds) {
    if (c.words[0] && literalValue(c.words[0]) === "proc" && c.words[1]) {
      const n = literalValue(c.words[1]);
      if (n) {
        out.add(n.replace(/^::/, ""));
      }
    }
  }
  return out;
}

export interface CheckOptions {
  /** The schema's flags for this dialect came from Libero's own table (the dump). */
  authoritative: boolean;
  /** Report commands the dialect does not have (only with a pragma). */
  unknownCommands: boolean;
  /** Match flags in any case (PDC: the help writes both -io_std and -IN_DELAY). */
  ignoreFlagCase?: boolean;
}

/** Diagnostics for one document in a known dialect. */
export function checkTcl(
  doc: TextDocument,
  commands: DialectCommands,
  dialect: TclDialect,
  opts: CheckOptions,
): Diagnostic[] {
  const text = doc.getText();
  const all = allCommands(tokenize(text));
  const procs = fileProcs(all);
  const out: Diagnostic[] = [];
  const range = (w: { start: number; end: number }) => ({
    start: doc.positionAt(w.start),
    end: doc.positionAt(w.end),
  });
  const label = DIALECT_LABEL[dialect];
  for (const c of all) {
    const first = c.words[0];
    if (!first || c.words.some((w) => !w.closed)) {
      continue;
    }
    const name = literalValue(first);
    if (!name) {
      continue;
    }
    const cmd = commands[name];
    if (!cmd) {
      if (
        opts.unknownCommands &&
        !TCL_BUILTINS.has(name) &&
        !procs.has(name) &&
        !name.includes("::") &&
        first.kind === "bare"
      ) {
        const near = closest(name, Object.keys(commands));
        out.push({
          range: range(first),
          severity: DiagnosticSeverity.Warning,
          source: "libero",
          message: `${label} Tcl has no command '${name}'.${near ? ` Did you mean '${near}'?` : ""}`,
        });
      }
      continue;
    }
    const seen = new Map<string, number>();
    /** Flags a misspelling was matched to: not reported again as missing. */
    const suggested = new Set<string>();
    const words = c.words;
    for (let i = 1; i < words.length; i++) {
      const w = words[i]!;
      if (!isFlagWord(w)) {
        continue;
      }
      const flagName = literalValue(w)!.slice(1);
      const flag = opts.ignoreFlagCase
        ? cmd.flags.find((f) => f.name.toLowerCase() === flagName.toLowerCase())
        : cmd.flags.find((f) => f.name === flagName);
      if (!flag) {
        if (cmd.flags.length === 0 && !opts.authoritative) {
          continue;
        }
        const near = closest(
          flagName,
          cmd.flags.map((f) => f.name),
        );
        if (near) {
          suggested.add(near);
        }
        out.push({
          range: range(w),
          severity: opts.authoritative ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
          source: "libero",
          message: `'${name}' has no flag -${flagName}.${near ? ` Did you mean -${near}?` : ""}`,
        });
        // Assume it takes a value unless the next word is a flag.
        const next = words[i + 1];
        if (next && !isFlagWord(next)) {
          i++;
        }
        continue;
      }
      seen.set(flag.name, (seen.get(flag.name) ?? 0) + 1);
      if (!flag.takesValue) {
        continue;
      }
      const valueWord = words[i + 1];
      if (!valueWord) {
        out.push({
          range: range(w),
          severity: DiagnosticSeverity.Error,
          source: "libero",
          message: `-${flag.name} needs a value.`,
        });
        continue;
      }
      i++;
      const value = literalValue(valueWord);
      if (flag.values && value !== undefined && !flag.list) {
        const v = value.trim().toLowerCase();
        const ok =
          flag.values.some((x) => x.toLowerCase() === v) || (isBooleanFlag(flag) && TCL_BOOLEANS.has(v));
        if (!ok) {
          const near = closest(value.trim(), flag.values);
          out.push({
            range: range(valueWord),
            severity: DiagnosticSeverity.Warning,
            source: "libero",
            message: near
              ? `'${value}' is not a value for ${name} -${flag.name}; did you mean '${near}'?`
              : `'${value}' is not a value for ${name} -${flag.name} (${flag.values.slice(0, 8).join(", ")}${flag.values.length > 8 ? ", …" : ""}).`,
          });
        }
      }
    }
    for (const f of cmd.flags) {
      if (f.repeat === "once" && (seen.get(f.name) ?? 0) > 1) {
        out.push({
          range: range(first),
          severity: DiagnosticSeverity.Warning,
          source: "libero",
          message: `-${f.name} is given more than once.`,
        });
      }
    }
    if (opts.authoritative) {
      const missing = cmd.flags
        .filter((f) => f.required && !seen.has(f.name) && !suggested.has(f.name))
        .map((f) => `-${f.name}`);
      if (missing.length) {
        out.push({
          range: range(first),
          severity: DiagnosticSeverity.Warning,
          source: "libero",
          message: `'${name}' needs ${missing.join(", ")}.`,
        });
      }
    }
  }
  return out;
}

function flagDetail(f: TclFlag): string {
  const parts = [f.required ? "required" : "optional"];
  if (f.repeat !== "once") {
    parts.push(f.repeat === "many" ? "repeatable" : "one or more");
  }
  if (!f.takesValue) {
    parts.push("switch");
  } else if (f.values) {
    parts.push(f.values.length <= 6 ? f.values.join(" | ") : `${f.values.length} values`);
  }
  return parts.join(", ");
}

/** The innermost command around the end of `text`, and the words before the cursor. */
export function siteAt(text: string): { cmd?: TclCommandNode; wordIndex: number; current?: TclWord } {
  const script = tokenize(text);
  const end = text.length;
  let cmd: TclCommandNode | undefined;
  for (const c of allCommands(script)) {
    // A command reaches the cursor when its last word does, or when it is still open (no newline yet).
    const last = c.words[c.words.length - 1];
    if (last && last.end >= end && (!cmd || c.start >= cmd.start)) {
      cmd = c;
    } else if (c.end >= end && !/[\n;]/.test(text.slice(c.end - 1, end)) && (!cmd || c.start >= cmd.start)) {
      cmd = c;
    }
  }
  if (!cmd) {
    return { wordIndex: 0 };
  }
  const last = cmd.words[cmd.words.length - 1]!;
  if (last.end >= end && !/\s$/.test(text)) {
    return { cmd, wordIndex: cmd.words.length - 1, current: last };
  }
  return { cmd, wordIndex: cmd.words.length };
}

/** Completions at the end of `before` (the document text up to the cursor). */
export function tclCompletions(
  before: string,
  commands: DialectCommands,
  dialect: TclDialect,
  offsetToPosition: (offset: number) => { line: number; character: number },
): CompletionItem[] {
  const site = siteAt(before);
  const end = before.length;
  const replace = (start: number) => ({ start: offsetToPosition(start), end: offsetToPosition(end) });
  if (site.wordIndex === 0) {
    const start = site.current ? site.current.start : end;
    return Object.values(commands).map((c) => ({
      label: c.name,
      kind: CompletionItemKind.Function,
      detail: `${DIALECT_LABEL[dialect]} command`,
      documentation: { kind: MarkupKind.Markdown, value: "```tcl\n" + signature(c) + "\n```" },
      textEdit: { range: replace(start), newText: c.name },
    }));
  }
  const words = site.cmd!.words;
  const name = literalValue(words[0]!);
  const cmd = name ? commands[name] : undefined;
  if (!cmd) {
    return [];
  }
  const prev = words[site.wordIndex - 1];
  const prevFlag =
    prev && isFlagWord(prev) ? cmd.flags.find((f) => f.name === literalValue(prev)!.slice(1)) : undefined;
  if (prevFlag?.takesValue) {
    if (!prevFlag.values) {
      return [];
    }
    // Inside `{…` or `"…`: replace only what follows the opening character.
    const cur = site.current;
    const opener = cur && (cur.kind === "braced" || cur.kind === "quoted") ? 1 : 0;
    const start = cur ? cur.start + opener : end;
    return prevFlag.values.map((v, i) => ({
      label: v,
      kind: CompletionItemKind.EnumMember,
      detail: `${name} -${prevFlag.name}`,
      sortText: String(i).padStart(4, "0"),
      textEdit: { range: replace(start), newText: v },
    }));
  }
  const cur = site.current;
  if (cur && !(cur.kind === "bare" && /^-?\w*$/.test(cur.text))) {
    return [];
  }
  const used = new Set(
    words
      .slice(1, site.wordIndex)
      .filter(isFlagWord)
      .map((w) => literalValue(w)!.slice(1)),
  );
  const start = cur ? cur.start : end;
  return cmd.flags
    .filter((f) => f.repeat !== "once" || !used.has(f.name))
    .map((f, i) => ({
      label: `-${f.name}`,
      kind: CompletionItemKind.Property,
      detail: flagDetail(f),
      sortText: `${f.required ? "0" : "1"}${String(i).padStart(4, "0")}`,
      filterText: `-${f.name}`,
      textEdit: { range: replace(start), newText: f.takesValue ? `-${f.name} ` : `-${f.name}` },
      ...(f.values ? { command: { title: "Suggest values", command: "editor.action.triggerSuggest" } } : {}),
    }));
}

/** Hover on a command name: its signature from the schema. */
export function tclHover(
  doc: TextDocument,
  offset: number,
  commands: DialectCommands,
  dialect: TclDialect,
): Hover | undefined {
  for (const c of allCommands(tokenize(doc.getText()))) {
    const w = c.words[0];
    if (w && offset >= w.start && offset <= w.end) {
      const name = literalValue(w);
      const cmd = name ? commands[name] : undefined;
      if (!cmd) {
        return undefined;
      }
      return {
        range: { start: doc.positionAt(w.start), end: doc.positionAt(w.end) },
        contents: {
          kind: MarkupKind.Markdown,
          value: `**${cmd.name}** — ${DIALECT_LABEL[dialect]} command\n\n\`\`\`tcl\n${signature(cmd)}\n\`\`\``,
        },
      };
    }
  }
  return undefined;
}
