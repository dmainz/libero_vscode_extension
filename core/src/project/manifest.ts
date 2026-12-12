import type { ComponentManifest } from "./model";

/**
 * Parse a component `<name>_manifest.txt` written by Libero. Shape (2026.1):
 *
 *   Component :  CORERESET
 *   Family    :  PolarFireSoC
 *
 *   HDL source files for all Synthesis and Simulation tools:
 *       /abs/path/file.v
 *   Stimulus files for all Simulation tools:
 *       /abs/path/tb.v
 */
export const MANIFEST_HDL = "HDL source files for all Synthesis and Simulation tools";
export const MANIFEST_STIMULUS = "Stimulus files for all Simulation tools";
export const MANIFEST_CONSTRAINTS = "Constraint files";

export function parseManifest(text: string, path: string): ComponentManifest {
  const header = new Map<string, string>();
  const sections = new Map<string, string[]>();
  let current: string[] | undefined;

  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === "") {
      continue;
    }
    if (/^\s/.test(raw)) {
      current?.push(raw.trim());
      continue;
    }
    const line = raw.trim();
    const section = /^(.*\S)\s*:$/.exec(line);
    if (section) {
      current = [];
      sections.set(section[1]!, current);
      continue;
    }
    const field = /^(\w+)\s*:\s*(.*)$/.exec(line);
    if (field) {
      header.set(field[1]!, field[2]!.trim());
    }
    current = undefined;
  }

  return {
    path,
    component: header.get("Component") ?? "",
    family: header.get("Family") ?? "",
    sections,
    hdlSources: sections.get(MANIFEST_HDL) ?? [],
    stimulus: sections.get(MANIFEST_STIMULUS) ?? [],
    constraints: sections.get(MANIFEST_CONSTRAINTS) ?? [],
  };
}
