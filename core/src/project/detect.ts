import { promises as fs } from "node:fs";
import * as path from "node:path";

/** Folders that never hold a .prjx worth offering (Libero outputs, VCS, packages). */
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".svn",
  "designer",
  "synthesis",
  "simulation",
  "smartgen",
  "tooldata",
  "viewdraw",
  "component",
  "stimulus",
]);

export interface FindOptions {
  /** Folder depth below each root to search (0 = the root only). Default 3. */
  maxDepth?: number;
}

/** Find .prjx files under the given folders, sorted by path. */
export async function findProjects(roots: string[], options: FindOptions = {}): Promise<string[]> {
  const maxDepth = options.maxDepth ?? 3;
  const found = new Set<string>();

  async function walk(dir: string, depth: number): Promise<void> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const subdirs: string[] = [];
    for (const e of entries) {
      if (e.isFile() && e.name.toLowerCase().endsWith(".prjx")) {
        found.add(path.join(dir, e.name));
      } else if (e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) {
        subdirs.push(path.join(dir, e.name));
      }
    }
    if (depth < maxDepth) {
      await Promise.all(subdirs.map((d) => walk(d, depth + 1)));
    }
  }

  await Promise.all(roots.map((r) => walk(r, 0)));
  return [...found].sort();
}

/** File types New Project offers: HDL sources and constraints. */
export const PROJECT_SOURCE_EXTENSIONS = [
  ".v",
  ".sv",
  ".vh",
  ".svh",
  ".vhd",
  ".vhdl",
  ".sdc",
  ".pdc",
  ".ndc",
  ".fdc",
];

/** Libero outputs and package folders New Project never offers files from. */
const SOURCE_SKIP_DIRS = new Set([
  "node_modules",
  "designer",
  "synthesis",
  "simulation",
  "component",
  "smartgen",
]);

export interface SourceSearchOptions {
  /** Folder depth below the root to search. Default 8. */
  maxDepth?: number;
  /** Stop after this many files. Default 2000. */
  limit?: number;
}

/**
 * HDL and constraint files under `root`, sorted by path, for a new project to link or
 * import. Skips Libero outputs, VCS and package folders, hidden folders, `build/` directly
 * under the root (where New Project puts projects), and every folder holding a .prjx: those
 * files belong to an existing project.
 */
export async function findSourceFiles(root: string, options: SourceSearchOptions = {}): Promise<string[]> {
  const maxDepth = options.maxDepth ?? 8;
  const limit = options.limit ?? 2000;
  const found: string[] = [];

  async function walk(dir: string, depth: number): Promise<void> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.isFile() && e.name.toLowerCase().endsWith(".prjx"))) {
      return;
    }
    const subdirs: string[] = [];
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isFile() && PROJECT_SOURCE_EXTENSIONS.includes(path.extname(e.name).toLowerCase())) {
        found.push(path.join(dir, e.name));
      } else if (
        e.isDirectory() &&
        !SOURCE_SKIP_DIRS.has(e.name) &&
        !e.name.startsWith(".") &&
        !(depth === 0 && e.name === "build")
      ) {
        subdirs.push(path.join(dir, e.name));
      }
    }
    if (depth < maxDepth) {
      for (const d of subdirs) {
        if (found.length >= limit) {
          return;
        }
        await walk(d, depth + 1);
      }
    }
  }

  await walk(root, 0);
  return found.slice(0, limit).sort();
}
