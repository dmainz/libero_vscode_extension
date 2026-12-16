import { CompletionItemKind, MarkupKind, type CompletionItem, type Hover } from "vscode-languageserver";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { allCommands, literalValue, tokenize, type TclCommandNode, type TclWord } from "@libero/core";
import { siteAt } from "./tclService";

/**
 * Plain Tcl help for every Tcl file, whatever its dialect: core commands, their subcommands, the
 * file's own procs and its variables. Summaries are this project's own wording.
 */
interface Builtin {
  syntax: string;
  summary: string;
  subcommands?: readonly string[];
}

const words = (s: string) => s.split(" ");

export const TCL_CORE: Readonly<Record<string, Builtin>> = {
  after: {
    syntax: "after ms ?script ...?",
    summary: "Wait, or run a script later.",
    subcommands: words("cancel idle info"),
  },
  append: { syntax: "append varName ?value ...?", summary: "Add text to the end of a variable." },
  apply: { syntax: "apply {args body ?namespace?} ?arg ...?", summary: "Call an anonymous function." },
  array: {
    syntax: "array subcommand arrayName ?arg ...?",
    summary: "Work with array variables.",
    subcommands: words(
      "anymore donesearch exists get names nextelement set size startsearch statistics unset",
    ),
  },
  break: { syntax: "break", summary: "Leave the innermost loop." },
  catch: {
    syntax: "catch script ?resultVar? ?optionsVar?",
    summary: "Run a script; return 1 on error instead of stopping.",
  },
  cd: { syntax: "cd ?dirName?", summary: "Change the working directory." },
  chan: {
    syntax: "chan subcommand channel ?arg ...?",
    summary: "Work with open channels (files, sockets, pipes).",
    subcommands: words(
      "blocked close configure copy create eof event flush gets names pending pipe pop postevent push puts read seek tell truncate",
    ),
  },
  clock: {
    syntax: "clock subcommand ?arg ...?",
    summary: "Read and format the time.",
    subcommands: words("add clicks format microseconds milliseconds scan seconds"),
  },
  close: { syntax: "close channel", summary: "Close a channel." },
  concat: { syntax: "concat ?arg ...?", summary: "Join lists into one list." },
  continue: { syntax: "continue", summary: "Skip to the next iteration of the innermost loop." },
  dict: {
    syntax: "dict subcommand ?arg ...?",
    summary: "Work with dictionaries (key/value lists).",
    subcommands: words(
      "append create exists filter for get getdef incr info keys lappend map merge remove replace set size unset update values with",
    ),
  },
  encoding: {
    syntax: "encoding subcommand ?arg ...?",
    summary: "Convert between character encodings.",
    subcommands: words("convertfrom convertto dirs names system"),
  },
  eof: { syntax: "eof channel", summary: "1 if the channel has reached end of file." },
  error: { syntax: "error message ?info? ?code?", summary: "Raise an error." },
  eval: { syntax: "eval arg ?arg ...?", summary: "Join the arguments and run them as a script." },
  exec: {
    syntax: "exec ?-ignorestderr? ?-keepnewline? ?--? arg ?arg ...?",
    summary: "Run an external program and return its output.",
  },
  exit: { syntax: "exit ?returnCode?", summary: "End the process." },
  expr: {
    syntax: "expr arg ?arg ...?",
    summary: "Evaluate an arithmetic or logical expression. Brace the expression.",
  },
  file: {
    syntax: "file subcommand name ?arg ...?",
    summary: "Work with file names and files.",
    subcommands: words(
      "atime attributes channels copy delete dirname executable exists extension isdirectory isfile join link lstat mkdir mtime nativename normalize owned pathtype readable readlink rename rootname separator size split stat system tail tempdir tempfile type volumes writable",
    ),
  },
  flush: { syntax: "flush channel", summary: "Write out a channel's buffered output." },
  for: { syntax: "for start test next body", summary: "C-style loop." },
  foreach: {
    syntax: "foreach varList list ?varList list ...? body",
    summary: "Run the body for each element of one or more lists.",
  },
  format: { syntax: "format formatString ?arg ...?", summary: "Build a string printf-style." },
  gets: { syntax: "gets channel ?varName?", summary: "Read one line from a channel." },
  glob: {
    syntax: "glob ?-directory dir? ?-nocomplain? ?-types types? ?--? pattern ?pattern ...?",
    summary: "List files matching patterns.",
  },
  global: { syntax: "global varName ?varName ...?", summary: "Use global variables inside a proc." },
  if: {
    syntax: "if expr ?then? body ?elseif expr body ...? ?else body?",
    summary: "Run a body when an expression is true.",
  },
  incr: { syntax: "incr varName ?increment?", summary: "Add to an integer variable (1 by default)." },
  info: {
    syntax: "info subcommand ?arg ...?",
    summary: "Ask the interpreter about commands, procs and variables.",
    subcommands: words(
      "args body class cmdcount commands complete coroutine default errorstack exists frame functions globals hostname level library loaded locals nameofexecutable object patchlevel procs script sharedlibextension tclversion vars",
    ),
  },
  join: { syntax: "join list ?joinString?", summary: "Join list elements into a string." },
  lappend: { syntax: "lappend varName ?value ...?", summary: "Add elements to a list variable." },
  lassign: {
    syntax: "lassign list ?varName ...?",
    summary: "Assign list elements to variables; return the rest.",
  },
  lindex: { syntax: "lindex list ?index ...?", summary: "Get an element of a list." },
  linsert: { syntax: "linsert list index ?element ...?", summary: "Return a list with elements inserted." },
  list: { syntax: "list ?arg ...?", summary: "Build a list." },
  llength: { syntax: "llength list", summary: "Number of elements in a list." },
  lmap: {
    syntax: "lmap varList list ?varList list ...? body",
    summary: "Like foreach, collecting the body's results into a list.",
  },
  lrange: { syntax: "lrange list first last", summary: "Return a slice of a list." },
  lrepeat: { syntax: "lrepeat count ?element ...?", summary: "Build a list by repeating elements." },
  lreplace: {
    syntax: "lreplace list first last ?element ...?",
    summary: "Return a list with a range replaced.",
  },
  lreverse: { syntax: "lreverse list", summary: "Return a list in reverse order." },
  lsearch: {
    syntax: "lsearch ?options? list pattern",
    summary: "Find elements in a list (-exact, -glob, -regexp, -all, -inline ...).",
  },
  lset: { syntax: "lset varName ?index ...? value", summary: "Change an element of a list variable." },
  lsort: {
    syntax: "lsort ?options? list",
    summary: "Sort a list (-ascii, -dictionary, -integer, -real, -decreasing, -unique ...).",
  },
  namespace: {
    syntax: "namespace subcommand ?arg ...?",
    summary: "Work with namespaces.",
    subcommands: words(
      "children code current delete ensemble eval exists export forget import inscope origin parent path qualifiers tail unknown upvar which",
    ),
  },
  open: {
    syntax: "open fileName ?access? ?permissions?",
    summary: "Open a file or pipe and return a channel.",
  },
  package: {
    syntax: "package subcommand ?arg ...?",
    summary: "Load and manage packages.",
    subcommands: words("forget ifneeded names present provide require unknown vcompare versions vsatisfies"),
  },
  pid: { syntax: "pid ?channel?", summary: "Process id of this process, or of a pipe's processes." },
  proc: { syntax: "proc name args body", summary: "Define a procedure." },
  puts: { syntax: "puts ?-nonewline? ?channel? string", summary: "Write a line (to stdout by default)." },
  pwd: { syntax: "pwd", summary: "The working directory." },
  read: {
    syntax: "read ?-nonewline? channel ?numChars?",
    summary: "Read from a channel (all of it by default).",
  },
  regexp: {
    syntax: "regexp ?options? exp string ?matchVar? ?subMatchVar ...?",
    summary: "Match a regular expression.",
  },
  regsub: {
    syntax: "regsub ?options? exp string subSpec ?varName?",
    summary: "Replace regular-expression matches.",
  },
  rename: { syntax: "rename oldName newName", summary: "Rename or delete (newName {}) a command." },
  return: { syntax: "return ?-code code? ?-level n? ?result?", summary: "Return from a proc or script." },
  scan: { syntax: "scan string format ?varName ...?", summary: "Parse a string sscanf-style." },
  seek: { syntax: "seek channel offset ?origin?", summary: "Move a channel's position." },
  set: { syntax: "set varName ?value?", summary: "Set or read a variable." },
  socket: { syntax: "socket ?options? host port", summary: "Open a TCP connection." },
  source: { syntax: "source ?-encoding name? fileName", summary: "Run a Tcl script file." },
  split: { syntax: "split string ?splitChars?", summary: "Split a string into a list." },
  string: {
    syntax: "string subcommand ?arg ...?",
    summary: "Work with strings.",
    subcommands: words(
      "cat compare equal first index is last length map match range repeat replace reverse tolower totitle toupper trim trimleft trimright wordend wordstart",
    ),
  },
  subst: {
    syntax: "subst ?-nobackslashes? ?-nocommands? ?-novariables? string",
    summary: "Substitute variables and commands in a string.",
  },
  switch: {
    syntax: "switch ?options? ?--? string {pattern body ...}",
    summary: "Run the body whose pattern matches (-exact, -glob, -regexp).",
  },
  tell: { syntax: "tell channel", summary: "A channel's current position." },
  throw: { syntax: "throw type message", summary: "Raise an error with an error code." },
  time: { syntax: "time script ?count?", summary: "Time a script." },
  try: {
    syntax: "try body ?on code vars body ...? ?trap pattern vars body ...? ?finally body?",
    summary: "Run a body and handle its errors.",
  },
  unset: { syntax: "unset ?-nocomplain? ?--? ?varName ...?", summary: "Delete variables." },
  update: { syntax: "update ?idletasks?", summary: "Process pending events." },
  uplevel: { syntax: "uplevel ?level? arg ?arg ...?", summary: "Run a script in a caller's scope." },
  upvar: {
    syntax: "upvar ?level? otherVar myVar ?otherVar myVar ...?",
    summary: "Link a local variable to a caller's variable.",
  },
  variable: { syntax: "variable name ?value? ?name value ...?", summary: "Declare namespace variables." },
  vwait: { syntax: "vwait varName", summary: "Process events until a variable is written." },
  while: { syntax: "while test body", summary: "Loop while an expression is true." },
};

/** Variables every Tcl script has. */
const STANDARD_VARS = words(
  "argc argv argv0 env errorCode errorInfo tcl_platform tcl_version tcl_patchLevel",
);

export interface FileProc {
  name: string;
  args: string;
}

/** The procs the file defines. */
export function fileProcs(commands: readonly TclCommandNode[]): Map<string, FileProc> {
  const procs = new Map<string, FileProc>();
  for (const c of commands) {
    const [kw, name, args] = c.words;
    const n = name && literalValue(name);
    if (kw && literalValue(kw) === "proc" && n && !procs.has(n)) {
      procs.set(n, { name: n, args: (args && literalValue(args)) ?? "" });
    }
  }
  return procs;
}

/** Names in a Tcl list word such as `{a b}` or `{{x 0} y}` (first element of each item). */
function listNames(w: TclWord | undefined): string[] {
  const v = w && literalValue(w);
  if (!v) {
    return [];
  }
  return [...v.matchAll(/\{\s*([A-Za-z_][\w:]*)[^{}]*\}|([A-Za-z_][\w:]*)/g)].map((m) => (m[1] ?? m[2])!);
}

/** The variables the file sets (set, foreach, proc arguments, global ...). */
export function fileVariables(commands: readonly TclCommandNode[]): Set<string> {
  const vars = new Set<string>();
  const add = (w: TclWord | undefined) => {
    const v = w && literalValue(w);
    if (v && /^[A-Za-z_][\w:]*(\(.*\))?$/.test(v)) {
      vars.add(v.replace(/\(.*$/, ""));
    }
  };
  for (const c of commands) {
    const w = c.words;
    switch (w[0] && literalValue(w[0])) {
      case "set":
      case "append":
      case "lappend":
      case "incr":
      case "lset":
        add(w[1]);
        break;
      case "foreach":
      case "lmap":
        for (let i = 1; i + 1 < w.length - 1; i += 2) {
          listNames(w[i]).forEach((n) => vars.add(n));
        }
        break;
      case "proc":
        listNames(w[2]).forEach((n) => vars.add(n));
        break;
      case "lassign":
      case "global":
        w.slice(w[0] && literalValue(w[0]) === "lassign" ? 2 : 1).forEach(add);
        break;
      case "variable":
        for (let i = 1; i < w.length; i += 2) {
          add(w[i]);
        }
        break;
      case "upvar":
        for (let i = w.length % 2 === 0 ? 3 : 2; i < w.length; i += 2) {
          add(w[i]);
        }
        break;
      case "gets":
        add(w[2]);
        break;
      case "catch":
        add(w[2]);
        add(w[3]);
        break;
      case "dict":
        if (w[1] && /^(for|map)$/.test(literalValue(w[1]) ?? "")) {
          listNames(w[2]).forEach((n) => vars.add(n));
        }
        break;
      case "for":
        // for {set i 0} ...: the start script's commands are already in the list.
        break;
    }
  }
  return vars;
}

type ToPosition = (offset: number) => { line: number; character: number };

/**
 * Plain Tcl completions at the end of `before`: commands and the file's procs at the start of a
 * command, subcommands after an ensemble, and variables after `$`.
 */
export function basicCompletions(before: string, text: string, toPosition: ToPosition): CompletionItem[] {
  const end = before.length;
  const range = (start: number) => ({ start: toPosition(start), end: toPosition(end) });
  const commands = allCommands(tokenize(text));

  const dollar = /(?<!\\)\$(\{?)((?:[A-Za-z_][\w]*|::)*)$/.exec(before);
  if (dollar) {
    const start = end - dollar[2]!.length;
    const vars = new Set([...fileVariables(commands), ...STANDARD_VARS]);
    return [...vars].sort().map((v) => ({
      label: v,
      kind: CompletionItemKind.Variable,
      textEdit: { range: range(start), newText: v },
    }));
  }

  const site = siteAt(before);
  if (site.wordIndex === 0) {
    const start = site.current ? site.current.start : end;
    const procs = [...fileProcs(commands).values()].map((p) => ({
      label: p.name,
      kind: CompletionItemKind.Function,
      detail: "proc in this file",
      documentation: { kind: MarkupKind.Markdown, value: "```tcl\n" + procSyntax(p) + "\n```" },
      textEdit: { range: range(start), newText: p.name },
    }));
    const core = Object.entries(TCL_CORE).map(([name, b]) => ({
      label: name,
      kind: CompletionItemKind.Keyword,
      detail: "Tcl command",
      documentation: builtinDoc(b),
      textEdit: { range: range(start), newText: name },
    }));
    return [...procs, ...core];
  }
  if (site.wordIndex === 1) {
    const name = literalValue(site.cmd!.words[0]!);
    const subs = name ? TCL_CORE[name]?.subcommands : undefined;
    const cur = site.current;
    if (subs && (!cur || (cur.kind === "bare" && /^\w*$/.test(cur.text)))) {
      const start = cur ? cur.start : end;
      return subs.map((s) => ({
        label: s,
        kind: CompletionItemKind.Method,
        detail: `${name} subcommand`,
        textEdit: { range: range(start), newText: s },
      }));
    }
  }
  return [];
}

function procSyntax(p: FileProc): string {
  return `proc ${p.name} {${p.args}}`;
}

function builtinDoc(b: Builtin) {
  return { kind: MarkupKind.Markdown, value: "```tcl\n" + b.syntax + "\n```\n\n" + b.summary };
}

/** Hover on a core Tcl command or a proc the file defines. */
export function basicHover(doc: TextDocument, offset: number): Hover | undefined {
  const commands = allCommands(tokenize(doc.getText()));
  for (const c of commands) {
    const w = c.words[0];
    if (w && offset >= w.start && offset <= w.end) {
      const name = literalValue(w);
      const proc = name ? fileProcs(commands).get(name) : undefined;
      const b = name ? TCL_CORE[name] : undefined;
      const value = proc
        ? `**${proc.name}** — proc in this file\n\n\`\`\`tcl\n${procSyntax(proc)}\n\`\`\``
        : b
          ? `**${name}** — Tcl command\n\n${builtinDoc(b).value}`
          : undefined;
      return value
        ? {
            range: { start: doc.positionAt(w.start), end: doc.positionAt(w.end) },
            contents: { kind: MarkupKind.Markdown, value },
          }
        : undefined;
    }
  }
  return undefined;
}
