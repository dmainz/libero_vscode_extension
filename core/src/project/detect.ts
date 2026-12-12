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
