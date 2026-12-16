/**
 * A small Tcl tokenizer (plan: no evaluation). It splits a script into commands and each command
 * into words, following Tcl's rules for braces, double quotes, brackets, backslashes, `;` and
 * newlines, and comments (`#` where a command could start). Command substitutions (`[...]`) inside
 * a word are tokenized too, so their commands can be completed and checked.
 */

export type WordKind = "bare" | "braced" | "quoted";

export interface TclWord {
  /** The word's source text, quotes or braces included. */
  text: string;
  /** Offsets into the script: [start, end). */
  start: number;
  end: number;
  kind: WordKind;
  /** True when the word is closed (a brace or quote word may be cut off at the end of the text). */
  closed: boolean;
  /** Commands inside `[...]` in this word (not in braced words, which Tcl does not substitute). */
  nested: TclCommandNode[];
}

export interface TclCommandNode {
  words: TclWord[];
  start: number;
  end: number;
}

export interface TclComment {
  start: number;
  end: number;
  text: string;
}

export interface TclScript {
  commands: TclCommandNode[];
  comments: TclComment[];
}

/** The word's value when it is literal (no substitution), else undefined. */
export function literalValue(w: TclWord): string | undefined {
  if (w.kind === "braced") {
    return w.closed ? w.text.slice(1, -1) : w.text.slice(1);
  }
  const body = w.kind === "quoted" ? w.text.slice(1, w.closed ? -1 : undefined) : w.text;
  if (/[$[\\]/.test(body)) {
    return undefined;
  }
  return body;
}

/**
 * Which words of a command are scripts, for Tcl's own control commands. Other commands' braced
 * words are data (Tcl decides only at run time), so they are left alone.
 */
export function scriptWordIndices(words: readonly TclWord[]): number[] {
  const lit = words.map((w) => (w.kind === "bare" ? w.text : undefined));
  const n = words.length;
  const last = n - 1;
  switch (lit[0]) {
    case "proc":
      return n >= 4 ? [3] : [];
    case "while":
      return n >= 3 ? [2] : [];
    case "for":
      return [1, 3, 4].filter((i) => i < n);
    case "foreach":
    case "lmap":
    case "uplevel":
      return n >= 3 ? [last] : [];
    case "catch":
    case "time":
      return n >= 2 ? [1] : [];
    case "eval":
      return words.map((_, i) => i).slice(1);
    case "namespace":
      return lit[1] === "eval" && n >= 4 ? [last] : [];
    case "dict":
      return (lit[1] === "for" || lit[1] === "map") && n >= 5 ? [last] : [];
    case "try": {
      const out = n >= 2 ? [1] : [];
      for (let i = 2; i < n; i++) {
        if (lit[i] === "finally" && i + 1 < n) {
          out.push(i + 1);
          i++;
        } else if ((lit[i] === "on" || lit[i] === "trap") && i + 3 < n) {
          out.push(i + 3);
          i += 3;
        }
      }
      return out;
    }
    case "if": {
      // if cond ?then? body ?elseif cond ?then? body ...? ?else? ?body?
      const out: number[] = [];
      let i = 2;
      while (i < n) {
        if (lit[i] === "then") {
          i++;
        }
        if (i < n) {
          out.push(i);
        }
        i++;
        if (lit[i] === "elseif") {
          i += 2;
        } else if (lit[i] === "else") {
          if (i + 1 < n) {
            out.push(i + 1);
          }
          break;
        } else if (i < n) {
          // Old style: a bare body after the last branch is the else body.
          out.push(i);
          break;
        }
      }
      return out;
    }
    default:
      return [];
  }
}

/** Which words of a command are expressions (whose `[...]` are command substitutions). */
export function expressionWordIndices(words: readonly TclWord[]): number[] {
  const lit = words.map((w) => (w.kind === "bare" ? w.text : undefined));
  switch (lit[0]) {
    case "if": {
      const out = words.length > 1 ? [1] : [];
      lit.forEach((l, i) => {
        if (l === "elseif" && i + 1 < words.length) {
          out.push(i + 1);
        }
      });
      return out;
    }
    case "while":
      return words.length > 1 ? [1] : [];
    case "for":
      return words.length > 2 ? [2] : [];
    case "expr":
      return words.map((_, i) => i).slice(1);
    default:
      return [];
  }
}

const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\r";

class Parser {
  i: number;
  comments: TclComment[] = [];
  /** Set when a `[` runs to the end of the text without its `]`. */
  unclosed = false;

  constructor(
    readonly s: string,
    start = 0,
    /** Inside `[...]`: `]` ends the script. */
    readonly nested = false,
  ) {
    this.i = start;
  }

  private skipBackslash(): void {
    // `\` + any character, `\` + newline (+ following whitespace) is a continuation.
    this.i += 2;
  }

  script(): TclCommandNode[] {
    const out: TclCommandNode[] = [];
    const s = this.s;
    while (this.i < s.length) {
      // Skip separators between commands.
      const c = s[this.i];
      if (isSpace(c) || c === "\n" || c === ";") {
        this.i++;
        continue;
      }
      if (c === "\\" && s[this.i + 1] === "\n") {
        this.skipBackslash();
        continue;
      }
      if (this.nested && c === "]") {
        return out;
      }
      if (c === "#") {
        this.comment();
        continue;
      }
      const cmd = this.command();
      if (cmd.words.length) {
        out.push(cmd);
      }
    }
    return out;
  }

  private comment(): void {
    const s = this.s;
    const start = this.i;
    while (this.i < s.length && s[this.i] !== "\n") {
      // A backslash-newline continues a comment onto the next line.
      if (s[this.i] === "\\") {
        this.i += 2;
        continue;
      }
      this.i++;
    }
    const end = Math.min(this.i, s.length);
    this.comments.push({ start, end, text: s.slice(start, end) });
  }

  private command(): TclCommandNode {
    const s = this.s;
    const words: TclWord[] = [];
    const start = this.i;
    while (this.i < s.length) {
      const c = s[this.i];
      if (isSpace(c)) {
        this.i++;
        continue;
      }
      if (c === "\\" && s[this.i + 1] === "\n") {
        this.skipBackslash();
        continue;
      }
      if (c === "\n" || c === ";" || (this.nested && c === "]")) {
        break;
      }
      words.push(this.word());
    }
    // Braced script arguments of Tcl's control commands (proc and loop bodies, if branches, ...)
    // are scripts too: tokenize them so their commands are completed and checked.
    for (const k of scriptWordIndices(words)) {
      const w = words[k]!;
      if (w.kind !== "braced") {
        continue;
      }
      const bodyStart = w.start + 1;
      const bodyEnd = w.closed ? w.end - 1 : w.end;
      const inner = new Parser(s.slice(0, bodyEnd), bodyStart);
      w.nested.push(...inner.script());
      this.comments.push(...inner.comments);
    }
    // Braced expressions (if/while/for conditions, expr) substitute `[...]` too.
    for (const k of expressionWordIndices(words)) {
      const w = words[k]!;
      if (w.kind !== "braced") {
        continue;
      }
      const bodyEnd = w.closed ? w.end - 1 : w.end;
      const text = s.slice(0, bodyEnd);
      for (let j = w.start + 1; j < bodyEnd; j++) {
        if (text[j] === "\\") {
          j++;
        } else if (text[j] === "[") {
          const inner = new Parser(text, j + 1, true);
          w.nested.push(...inner.script());
          this.comments.push(...inner.comments);
          j = inner.i;
        }
      }
    }
    return { words, start, end: this.i };
  }

  private word(): TclWord {
    const s = this.s;
    const start = this.i;
    const nested: TclCommandNode[] = [];
    if (s[this.i] === "{") {
      let depth = 0;
      while (this.i < s.length) {
        const c = s[this.i];
        if (c === "\\") {
          this.i += 2;
          continue;
        }
        if (c === "{") {
          depth++;
        } else if (c === "}") {
          depth--;
          if (depth === 0) {
            this.i++;
            // Tcl requires a separator after the close brace; tolerate extra characters as one word.
            this.bareTail(nested);
            return { text: s.slice(start, this.i), start, end: this.i, kind: "braced", closed: true, nested };
          }
        }
        this.i++;
      }
      return { text: s.slice(start), start, end: s.length, kind: "braced", closed: false, nested };
    }
    if (s[this.i] === '"') {
      this.i++;
      while (this.i < s.length) {
        const c = s[this.i];
        if (c === "\\") {
          this.i += 2;
          continue;
        }
        if (c === "[") {
          nested.push(...this.substitution());
          continue;
        }
        if (c === '"') {
          this.i++;
          this.bareTail(nested);
          return { text: s.slice(start, this.i), start, end: this.i, kind: "quoted", closed: true, nested };
        }
        this.i++;
      }
      return { text: s.slice(start), start, end: s.length, kind: "quoted", closed: false, nested };
    }
    this.unclosed = false;
    this.bareTail(nested);
    return { text: s.slice(start, this.i), start, end: this.i, kind: "bare", closed: !this.unclosed, nested };
  }

  /** Reads a bare word (or the rest of one) up to a separator. */
  private bareTail(nested: TclCommandNode[]): void {
    const s = this.s;
    while (this.i < s.length) {
      const c = s[this.i];
      if (isSpace(c) || c === "\n" || c === ";" || (this.nested && c === "]")) {
        return;
      }
      if (c === "\\") {
        if (s[this.i + 1] === "\n") {
          return;
        }
        this.i += 2;
        continue;
      }
      if (c === "[") {
        nested.push(...this.substitution());
        continue;
      }
      this.i++;
    }
  }

  /** `[script]` at this.i; returns its commands and moves past the closing bracket. */
  private substitution(): TclCommandNode[] {
    const inner = new Parser(this.s, this.i + 1, true);
    const cmds = inner.script();
    this.comments.push(...inner.comments);
    if (inner.i < this.s.length) {
      this.i = inner.i + 1;
    } else {
      this.i = inner.i;
      this.unclosed = true;
    }
    return cmds;
  }
}

export function tokenize(text: string): TclScript {
  const p = new Parser(text);
  const commands = p.script();
  return { commands, comments: p.comments };
}

/** Every command, nested substitutions included, in source order. */
export function allCommands(script: TclScript): TclCommandNode[] {
  const out: TclCommandNode[] = [];
  const visit = (cmds: TclCommandNode[]) => {
    for (const c of cmds) {
      out.push(c);
      for (const w of c.words) {
        visit(w.nested);
      }
    }
  };
  visit(script.commands);
  return out;
}
