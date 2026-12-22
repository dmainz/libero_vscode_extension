import { promises as fs } from "node:fs";
import * as path from "node:path";

/**
 * Starting the Libero GUI so the desktop treats it as its own application.
 *
 * A process VS Code spawns inherits more than VS Code's systemd scope: under Ubuntu's
 * snap it also inherits the AppArmor label snap.code.code, which the window manager
 * reads (/proc/<pid>/attr/current) to tie a window to a snap. GNOME then files the
 * Libero window under VS Code's dock icon, whatever scope it runs in. Neither the
 * scope nor the label can be shed from inside, so on Linux with systemd-run the GUI is
 * started by the systemd user manager as a transient service named
 * app-<desktop-file-id>-<random>.service (systemd's XDG app naming, which GNOME maps
 * back to the .desktop file): it is then no descendant of VS Code at all.
 *
 * Such a service gets the user manager's environment (the desktop session's), not
 * VS Code's, so the variables Libero needs from VS Code's are passed explicitly.
 */

export interface GuiCommand {
  command: string;
  args: string[];
}

/** Escapes a string for a systemd unit name, as systemd-escape does. */
export function systemdEscape(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (/[A-Za-z0-9:_]/.test(c) || (c === "." && i > 0)) {
      out += c;
    } else {
      for (const b of Buffer.from(c, "utf8")) {
        out += `\\x${b.toString(16).padStart(2, "0")}`;
      }
    }
  }
  return out;
}

/**
 * The command that starts `exe args` in `cwd`: through systemd-run as a user service
 * named after `desktopId` (or "libero" when no launcher is known), with `setenv` passed
 * on, when `systemdRun` is given; else `exe` directly.
 */
export function guiCommand(
  exe: string,
  args: string[],
  options: {
    systemdRun?: string;
    desktopId?: string;
    unique: string;
    cwd: string;
    setenv?: Record<string, string>;
  },
): GuiCommand {
  if (!options.systemdRun) {
    return { command: exe, args };
  }
  const unit = `app-${systemdEscape(options.desktopId ?? "libero")}-${systemdEscape(options.unique)}`;
  const setenv = Object.entries(options.setenv ?? {})
    .filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !/[\r\n]/.test(v))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `--setenv=${k}=${v}`);
  return {
    command: options.systemdRun,
    args: [
      "--user",
      "--quiet",
      "--collect",
      `--unit=${unit}.service`,
      `--working-directory=${options.cwd}`,
      ...setenv,
      exe,
      ...args,
    ],
  };
}

/**
 * The variables of VS Code's environment a GUI started by the user manager still needs:
 * license settings (LM_LICENSE_FILE, *_LICENSE_FILE and the like) and Libero's own.
 */
export function guiPassEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && /LICENSE|^LM_|^LIBERO|^MICROCHIP|^ACTEL/i.test(k)) {
      out[k] = v;
    }
  }
  return out;
}

/** Folders holding .desktop files, most specific first (XDG base directory spec). */
export function applicationDirs(env: NodeJS.ProcessEnv, home: string): string[] {
  const dataHome = env.XDG_DATA_HOME || path.join(home, ".local", "share");
  const dataDirs = (env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":").filter(Boolean);
  return [dataHome, ...dataDirs].map((d) => path.join(d, "applications"));
}

/** The Exec value of a .desktop file's [Desktop Entry] group. */
export function desktopExec(text: string): string | undefined {
  let inEntry = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inEntry = line === "[Desktop Entry]";
    } else if (inEntry && line.startsWith("Exec=")) {
      return line.slice("Exec=".length);
    }
  }
  return undefined;
}

/**
 * The desktop file id (file name without .desktop) of the first launcher whose Exec runs
 * `exe`, searching `dirs` in order; undefined when none does.
 */
export async function findDesktopId(exe: string, dirs: string[]): Promise<string | undefined> {
  for (const dir of dirs) {
    let names: string[];
    try {
      names = (await fs.readdir(dir)).filter((n) => n.endsWith(".desktop")).sort();
    } catch {
      continue;
    }
    for (const n of names) {
      let text: string;
      try {
        text = await fs.readFile(path.join(dir, n), "utf8");
      } catch {
        continue;
      }
      const exec = desktopExec(text);
      if (exec && execRuns(exec, exe)) {
        return n.slice(0, -".desktop".length);
      }
    }
  }
  return undefined;
}

function execRuns(exec: string, exe: string): boolean {
  return exec.split(/\s+/).some((word) => word.replace(/^["']|["']$/g, "") === exe);
}

/**
 * The environment for the GUI: VS Code's, without the variables that tie a child to the
 * launcher that started VS Code (snap and GIO launch hints).
 */
export function guiEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (
      k.startsWith("SNAP") ||
      k.startsWith("GIO_LAUNCHED_DESKTOP_FILE") ||
      k === "BAMF_DESKTOP_FILE_HINT" ||
      k === "DESKTOP_STARTUP_ID" ||
      k === "XDG_ACTIVATION_TOKEN"
    ) {
      continue;
    }
    out[k] = v;
  }
  return out;
}
