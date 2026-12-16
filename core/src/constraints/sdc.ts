import { allCommands, literalValue, tokenize, type TclWord } from "../tcl/tokenizer";
import { netlistMatches, type NetlistNames, type NetlistObjectKind } from "../netlist/verilogNetlist";
import type { ConstraintIssue } from "./pdc";

/** SDC object queries answered from the synthesized netlist. */
export const NETLIST_QUERIES: Record<string, NetlistObjectKind> = {
  get_cells: "cells",
  get_pins: "pins",
  get_nets: "nets",
};

const SINGULAR: Record<NetlistObjectKind, string> = { cells: "cell", pins: "pin", nets: "net" };

/** Flags whose value is not a pattern (`-of_objects` changes what the patterns mean: skip). */
const VALUE_FLAGS = new Set(["-filter"]);

export interface SdcPattern {
  kind: NetlistObjectKind;
  pattern: string;
  /** Offsets of the pattern in the text. */
  start: number;
  end: number;
}

/**
 * The literal patterns of every get_cells, get_pins and get_nets in an SDC text. Queries with
 * substitutions or `-of_objects` are left out, since their objects are not known before run time.
 */
export function sdcNetlistPatterns(text: string): SdcPattern[] {
  const out: SdcPattern[] = [];
  for (const c of allCommands(tokenize(text))) {
    const name = c.words[0] && literalValue(c.words[0]);
    const kind = name ? NETLIST_QUERIES[name] : undefined;
    if (!kind) {
      continue;
    }
    const args = c.words.slice(1);
    if (args.some((w) => literalValue(w) === "-of_objects")) {
      continue;
    }
    for (let k = 0; k < args.length; k++) {
      const w = args[k]!;
      const v = literalValue(w);
      if (v === undefined) {
        continue;
      }
      if (v.startsWith("-")) {
        if (VALUE_FLAGS.has(v)) {
          k++;
        }
        continue;
      }
      out.push(...wordPatterns(w, v, kind));
    }
  }
  return out;
}

function wordPatterns(w: TclWord, value: string, kind: NetlistObjectKind): SdcPattern[] {
  const base = w.start + (w.kind === "bare" ? 0 : 1);
  const out: SdcPattern[] = [];
  const re = /\S+/g;
  for (let m = re.exec(value); m; m = re.exec(value)) {
    out.push({ kind, pattern: m[0], start: base + m.index, end: base + m.index + m[0].length });
  }
  return out;
}

/** Patterns that match nothing in the synthesized netlist (rule netlist-object-not-found). */
export function checkSdcNetlistObjects(file: string, text: string, names: NetlistNames): ConstraintIssue[] {
  return sdcNetlistPatterns(text)
    .filter((p) => !netlistMatches(names, p.kind, p.pattern))
    .map((p) => {
      // Libero 2026.1's SDC check rejects `inst:PIN` (spike notes): suggest the `/` form.
      const slash = p.kind === "pins" ? p.pattern.replace(/:([^:/]*)$/, "/$1") : p.pattern;
      const message =
        slash !== p.pattern && netlistMatches(names, "pins", slash)
          ? `Libero's SDC check rejects the inst:PIN form: write ${slash}.`
          : `No ${SINGULAR[p.kind]} matches ${p.pattern} in the synthesized netlist of ${names.top}.`;
      return {
        file,
        start: p.start,
        end: p.end,
        severity: "warning" as const,
        rule: "netlist-object-not-found" as const,
        message,
      };
    });
}
