/**
 * Tcl text helpers for generated Libero jobs.
 *
 * Values are written as brace-quoted words, the form Libero's own exported scripts
 * and the Tcl Command Reference use (`-file {path}`). Paths use forward slashes,
 * which Libero accepts on Windows and Linux.
 */

/** Brace-quote a value so Tcl takes it literally. */
export function tclWord(value: string): string {
  if (isBraceSafe(value)) {
    return `{${value}}`;
  }
  // Fallback for unbalanced braces or a trailing backslash: backslash-escape every special character.
  return `"${value.replace(/[\\"$[\]{}]/g, (c) => `\\${c}`)}"`;
}

/** Normalise a path for Tcl (forward slashes) and quote it. */
export function tclPath(p: string): string {
  return tclWord(p.replace(/\\/g, "/"));
}

/** Render `cmd -flag value ...`; boolean values become TRUE/FALSE, arrays repeat the flag. */
export function tclCommand(
  name: string,
  args: ReadonlyArray<readonly [string, string | boolean | readonly string[]]> = [],
): string {
  const parts = [name];
  for (const [flag, value] of args) {
    if (Array.isArray(value)) {
      for (const v of value as readonly string[]) {
        parts.push(`-${flag}`, tclWord(v));
      }
    } else if (typeof value === "boolean") {
      parts.push(`-${flag}`, value ? "TRUE" : "FALSE");
    } else {
      parts.push(`-${flag}`, tclWord(value as string));
    }
  }
  return parts.join(" ");
}

function isBraceSafe(value: string): boolean {
  if (value.endsWith("\\")) {
    return false;
  }
  let depth = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "{") {
      depth++;
    } else if (c === "}" && --depth < 0) {
      return false;
    }
  }
  return depth === 0;
}
