/**
 * Libero Tcl command schemas: names, flags and enumerated values only (no descriptions).
 *
 * Built at run time from the user's install (docs/spikes/M5-libero-tcl.md): Libero's own
 * `dump_tcl_support` for the project dialect, and the installed help's Tcl Command Reference for
 * every dialect. Nothing generated from the install is stored in this repository.
 */

/**
 * The Tcl interpreters a file can be written for: the script dialects, plus the constraint
 * dialects (PDC, SDC) that are chosen by file extension.
 */
export type TclDialect =
  "project" | "flashpro" | "smarttime" | "smartpower" | "smartdebug" | "derive" | "pdc" | "sdc";

/** Script dialects: set by a pragma or inferred from the commands a script uses. */
export const TCL_DIALECTS: readonly TclDialect[] = [
  "project",
  "flashpro",
  "smarttime",
  "smartpower",
  "smartdebug",
  "derive",
];

/**
 * Constraint dialects, chosen by file extension (.pdc, .sdc). PDC commands come from the help's
 * "PDC Commands for <family>" chapter; SDC files use SmartTime's commands (the SDC reference
 * lives in the SmartTime Tcl section).
 */
export const CONSTRAINT_DIALECTS: readonly TclDialect[] = ["pdc", "sdc"];

/** How often a flag may appear. */
export type FlagRepeat = "once" | "many" | "atLeastOne";

export interface TclFlag {
  /** Without the leading dash. */
  name: string;
  required: boolean;
  repeat: FlagRepeat;
  /** False for a switch that takes no value. */
  takesValue: boolean;
  /** Allowed values when the value is one of a fixed set (as Libero spells them). */
  values?: string[];
  /** The value is a Tcl list. */
  list?: boolean;
}

export interface TclCommand {
  name: string;
  flags: TclFlag[];
  /** Positional (non-flag) arguments, by name. */
  positional?: string[];
}

export type DialectCommands = Record<string, TclCommand>;

export const TCL_SCHEMA_FORMAT = 2;

export interface TclSchema {
  format: number;
  liberoVersion: string;
  family: string;
  /** Where each part came from. */
  sources: { dump: boolean; help: boolean };
  dialects: Partial<Record<TclDialect, DialectCommands>>;
}

/** Merges command lists; for a command in both, `primary`'s flags win and `secondary` adds what is missing. */
export function mergeCommands(primary: DialectCommands, secondary: DialectCommands): DialectCommands {
  const out: DialectCommands = { ...secondary };
  for (const [name, p] of Object.entries(primary)) {
    const s = secondary[name];
    if (!s) {
      out[name] = p;
      continue;
    }
    const flags = p.flags.map((f) => {
      const other = s.flags.find((g) => g.name === f.name);
      // The dump leaves some enumerations as a placeholder ("tool name"); the help lists them.
      return !f.values && other?.values ? { ...f, values: other.values } : f;
    });
    for (const g of s.flags) {
      if (!flags.some((f) => f.name === g.name)) {
        flags.push(g);
      }
    }
    out[name] = {
      name,
      flags,
      ...((p.positional ?? s.positional) ? { positional: p.positional ?? s.positional } : {}),
    };
  }
  return out;
}

/** Client → server: the schema for the active project, and its folder (to skip Libero's own scripts). */
export const TCL_SCHEMA_NOTIFICATION = "libero/tclSchema";

export interface TclSchemaParams {
  schema?: TclSchema;
  projectDir?: string;
}
