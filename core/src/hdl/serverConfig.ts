/**
 * Config files that point the HDL language servers at Libero's macro stubs:
 * slang-server reads `.slang/server.json` and VHDL-LS reads `vhdl_ls.toml`, both in the
 * workspace root. The user may already have either file, so the extension changes only the
 * parts it owns and leaves everything else as written.
 */

export const SLANG_CONFIG = ".slang/server.json";
export const VHDL_LS_CONFIG = "vhdl_ls.toml";

export type ConfigEdit =
  { kind: "unchanged" } | { kind: "write"; text: string } | { kind: "skip"; reason: string };

/** Removes `//` and `/* *\/` comments and trailing commas outside strings (the file is JSONC). */
export function stripJsonc(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"') {
      const m = /^"(?:[^"\\]|\\.)*"/.exec(text.slice(i));
      const s = m ? m[0] : text.slice(i);
      out += s;
      i += s.length;
    } else if (text.startsWith("//", i)) {
      while (i < text.length && text[i] !== "\n") {
        i++;
      }
    } else if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

interface SlangIndexEntry {
  dirs?: string[];
  [k: string]: unknown;
}

/**
 * Makes `.slang/server.json` index `stubDir` (outside the workspace, so the default workspace
 * scan stays). Index entries whose dirs are all under `ownedRoot` (earlier stubs of this
 * extension) are replaced; other entries and keys are kept. Comments in an existing file are
 * lost when it is rewritten, so a file that already says the right thing is left alone.
 */
export function slangConfigEdit(
  existing: string | undefined,
  stubDir: string,
  ownedRoot: string,
): ConfigEdit {
  let config: Record<string, unknown> = {};
  if (existing !== undefined && existing.trim() !== "") {
    try {
      const parsed: unknown = JSON.parse(stripJsonc(existing));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { kind: "skip", reason: `${SLANG_CONFIG} is not a JSON object` };
      }
      config = parsed as Record<string, unknown>;
    } catch (e) {
      return { kind: "skip", reason: `${SLANG_CONFIG} could not be read: ${(e as Error).message}` };
    }
  }
  const index = config.index;
  if (index !== undefined && !Array.isArray(index)) {
    return { kind: "skip", reason: `${SLANG_CONFIG}: "index" is not a list` };
  }
  const entries = (index ?? []) as SlangIndexEntry[];
  const owned = (e: SlangIndexEntry) =>
    Array.isArray(e.dirs) && e.dirs.length > 0 && e.dirs.every((d) => isUnder(d, ownedRoot));
  const mine = entries.filter(owned);
  if (mine.length === 1 && mine[0]!.dirs!.length === 1 && mine[0]!.dirs![0] === stubDir) {
    return { kind: "unchanged" };
  }
  config.index = [...entries.filter((e) => !owned(e)), { dirs: [stubDir] }];
  return { kind: "write", text: `${JSON.stringify(config, null, 2)}\n` };
}

const BEGIN = "# BEGIN libero-vscode: macro library (managed; edits between these lines are replaced)";
const END = "# END libero-vscode";

/**
 * Makes `vhdl_ls.toml` map `library` to `file`. The lines the extension owns sit between marker
 * comments inside the `[libraries]` table; the rest of the file is kept. A library of the same
 * name defined outside the markers belongs to the user, so the file is then left alone.
 */
export function vhdlLsConfigEdit(existing: string | undefined, library: string, file: string): ConfigEdit {
  const lib = library.toLowerCase();
  const managed = [BEGIN, `${lib}.files = [${JSON.stringify(file)}]`, END];
  if (existing === undefined || existing.trim() === "") {
    return { kind: "write", text: ["[libraries]", ...managed, ""].join("\n") };
  }
  const lines = existing.split(/\r?\n/);
  const b = lines.indexOf(BEGIN);
  const e = b < 0 ? -1 : lines.indexOf(END, b);
  const outside = b < 0 ? lines : [...lines.slice(0, b), ...lines.slice(e < 0 ? lines.length : e + 1)];
  if (definesLibrary(outside, lib)) {
    return { kind: "skip", reason: `${VHDL_LS_CONFIG} already defines library ${lib}` };
  }
  let next: string[];
  if (b >= 0 && e >= 0) {
    next = [...lines.slice(0, b), ...managed, ...lines.slice(e + 1)];
  } else {
    const header = lines.findIndex((l) => /^\s*\[libraries\]\s*(#.*)?$/.test(l));
    next =
      header >= 0
        ? [...lines.slice(0, header + 1), ...managed, ...lines.slice(header + 1)]
        : [...lines, ...(lines[lines.length - 1] === "" ? [] : [""]), "[libraries]", ...managed, ""];
  }
  const text = next.join("\n");
  return text === existing ? { kind: "unchanged" } : { kind: "write", text };
}

/** True when `lines` set `<lib>.files` (dotted key under [libraries] or a [libraries.<lib>] table). */
function definesLibrary(lines: string[], lib: string): boolean {
  const key = new RegExp(`^\\s*"?${escapeRe(lib)}"?\\s*\\.\\s*files\\s*=`, "i");
  const table = new RegExp(`^\\s*\\[\\s*libraries\\s*\\.\\s*"?${escapeRe(lib)}"?\\s*\\]`, "i");
  return lines.some((l) => key.test(l) || table.test(l));
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isUnder(p: string, root: string): boolean {
  const norm = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "");
  return norm(p) === norm(root) || norm(p).startsWith(`${norm(root)}/`);
}
