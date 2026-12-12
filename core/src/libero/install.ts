import { constants as fsConstants, promises as fs } from "node:fs";
import * as path from "node:path";

/**
 * Libero install discovery: the `libero.installPath` setting, then PATH, then
 * common install locations. Layout observed on Linux, 2026.1:
 *
 *   /opt/microchip/Libero_SoC_2026.1/              install root
 *     LiberoConfig.txt                             "Release:\n\tLibero SoC 2026.1\nVersion:\n\t2026.1.0.17"
 *     Libero_SoC/Designer/bin/libero               project-manager executable
 *     Libero_SoC/Designer/bin/FPExpress            FlashPro Express
 *
 * Windows installs are expected to follow the same pattern with .exe files; this is
 * unverified until a Windows fixture exists.
 */

export type InstallSource = "setting" | "path" | "default-location";

export interface LiberoInstall {
  /** Install root (the folder that holds LiberoConfig.txt), or the closest guess. */
  root: string;
  /** Absolute path to the libero executable. */
  libero: string;
  /** Absolute path to FlashPro Express, when present. */
  fpExpress?: string;
  /** e.g. "2026.1"; empty when it cannot be determined. */
  release: string;
  /** e.g. "2026.1.0.17"; empty when it cannot be determined. */
  version: string;
  source: InstallSource;
}

/** File-system access, injectable for tests. */
export interface DiscoveryHost {
  platform: NodeJS.Platform;
  /** PATH value. */
  pathEnv: string;
  isFile(p: string): Promise<boolean>;
  readFile(p: string): Promise<string | undefined>;
  readdir(p: string): Promise<string[]>;
}

export const nodeDiscoveryHost: DiscoveryHost = {
  platform: process.platform,
  pathEnv: process.env.PATH ?? "",
  async isFile(p) {
    try {
      const st = await fs.stat(p);
      if (!st.isFile()) {
        return false;
      }
      if (process.platform !== "win32") {
        await fs.access(p, fsConstants.X_OK);
      }
      return true;
    } catch {
      return false;
    }
  },
  async readFile(p) {
    try {
      return await fs.readFile(p, "utf8");
    } catch {
      return undefined;
    }
  },
  async readdir(p) {
    try {
      return await fs.readdir(p);
    } catch {
      return [];
    }
  },
};

const DEFAULT_PARENTS: Record<string, string[]> = {
  linux: ["/opt/microchip", "/usr/local/microchip", "/opt/Microchip"],
  win32: ["C:\\Microchip", "C:\\Program Files\\Microchip"],
};

/** Relative executable locations below an install root, newest layout first. */
const BIN_DIRS = [path.join("Libero_SoC", "Designer", "bin"), path.join("Designer", "bin")];

/** Find every install, best candidate first (setting, then PATH, then newest default location). */
export async function discoverInstalls(
  setting: string | undefined,
  host: DiscoveryHost = nodeDiscoveryHost,
): Promise<LiberoInstall[]> {
  const out: LiberoInstall[] = [];
  const seen = new Set<string>();
  const add = (i: LiberoInstall | undefined) => {
    if (i && !seen.has(i.libero)) {
      seen.add(i.libero);
      out.push(i);
    }
  };

  if (setting) {
    add(await installFrom(setting, "setting", host));
  }
  const exe = exeName("libero", host.platform);
  const sep = host.platform === "win32" ? ";" : ":";
  for (const dir of host.pathEnv.split(sep).filter(Boolean)) {
    const candidate = path.join(dir, exe);
    if (await host.isFile(candidate)) {
      add(await installFrom(candidate, "path", host));
    }
  }
  const defaults: LiberoInstall[] = [];
  for (const parent of DEFAULT_PARENTS[host.platform] ?? []) {
    for (const name of await host.readdir(parent)) {
      if (/^Libero_SoC/i.test(name)) {
        const i = await installFrom(path.join(parent, name), "default-location", host);
        if (i) {
          defaults.push(i);
        }
      }
    }
  }
  defaults.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  defaults.forEach(add);
  return out;
}

/** The first usable install, or undefined. */
export async function discoverInstall(
  setting: string | undefined,
  host: DiscoveryHost = nodeDiscoveryHost,
): Promise<LiberoInstall | undefined> {
  return (await discoverInstalls(setting, host))[0];
}

/**
 * Resolve an install from a path that is either the install root, a folder inside it,
 * or the libero executable itself.
 */
export async function installFrom(
  p: string,
  source: InstallSource,
  host: DiscoveryHost = nodeDiscoveryHost,
): Promise<LiberoInstall | undefined> {
  const exe = exeName("libero", host.platform);
  let libero: string | undefined;
  if (path.basename(p).toLowerCase() === exe.toLowerCase() && (await host.isFile(p))) {
    libero = p;
  } else {
    for (const bin of ["", ...BIN_DIRS, "bin"]) {
      const candidate = path.join(p, bin, exe);
      if (await host.isFile(candidate)) {
        libero = candidate;
        break;
      }
    }
  }
  if (!libero) {
    return undefined;
  }
  const binDir = path.dirname(libero);
  const root = await findRoot(binDir, host);
  const fp = path.join(binDir, exeName("FPExpress", host.platform));
  const { release, version } = await readVersion(root, host);
  return {
    root,
    libero,
    fpExpress: (await host.isFile(fp)) ? fp : undefined,
    release,
    version,
    source,
  };
}

async function findRoot(binDir: string, host: DiscoveryHost): Promise<string> {
  let dir = binDir;
  for (let i = 0; i < 4; i++) {
    if ((await host.readFile(path.join(dir, "LiberoConfig.txt"))) !== undefined) {
      return dir;
    }
    const up = path.dirname(dir);
    if (up === dir) {
      break;
    }
    dir = up;
  }
  // No LiberoConfig.txt: assume <root>/Libero_SoC/Designer/bin or <root>/Designer/bin.
  const designer = path.dirname(binDir);
  const parent = path.dirname(designer);
  return path.basename(parent) === "Libero_SoC" ? path.dirname(parent) : parent;
}

export async function readVersion(
  root: string,
  host: DiscoveryHost,
): Promise<{ release: string; version: string }> {
  const text = await host.readFile(path.join(root, "LiberoConfig.txt"));
  if (text) {
    const parsed = parseLiberoConfig(text);
    if (parsed.version || parsed.release) {
      return parsed;
    }
  }
  const m = /Libero_SoC_v?(\d{4}\.\d+)/i.exec(path.basename(root));
  return { release: m?.[1] ?? "", version: "" };
}

/** Parse LiberoConfig.txt (section headings followed by tab-indented values). */
export function parseLiberoConfig(text: string): { release: string; version: string } {
  const lines = text.split(/\r?\n/);
  const valueAfter = (heading: string) => {
    const i = lines.findIndex((l) => l.trim() === heading);
    return i >= 0 ? (lines[i + 1] ?? "").trim() : "";
  };
  const releaseLine = valueAfter("Release:");
  const release = /(\d{4}\.\d+)/.exec(releaseLine)?.[1] ?? "";
  const version = valueAfter("Version:");
  return { release: release || version.split(".").slice(0, 2).join("."), version };
}

function exeName(base: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? `${base}.exe` : base;
}
