import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applicationDirs,
  desktopExec,
  findDesktopId,
  guiCommand,
  guiEnv,
  guiPassEnv,
  systemdEscape,
} from "../src";

const EXE = "/opt/vendor/Libero_X/Designer/bin/libero";

describe("systemdEscape", () => {
  it("escapes dashes and other characters as systemd-escape does", () => {
    expect(systemdEscape("Vendor-Libero_SoC_1.2")).toBe("Vendor\\x2dLibero_SoC_1.2");
    expect(systemdEscape("libero")).toBe("libero");
    expect(systemdEscape(".x y")).toBe("\\x2ex\\x20y");
  });
});

describe("guiCommand", () => {
  it("starts the GUI as a user service named after its launcher", () => {
    expect(
      guiCommand(EXE, ["/p/a.prjx"], {
        systemdRun: "/usr/bin/systemd-run",
        desktopId: "my-libero",
        unique: "42",
        cwd: "/p",
        setenv: { LM_LICENSE_FILE: "port@host", "BAD-NAME": "x", MULTI: "a\nb" },
      }),
    ).toEqual({
      command: "/usr/bin/systemd-run",
      args: [
        "--user",
        "--quiet",
        "--collect",
        "--unit=app-my\\x2dlibero-42.service",
        "--working-directory=/p",
        "--setenv=LM_LICENSE_FILE=port@host",
        EXE,
        "/p/a.prjx",
      ],
    });
  });

  it("names the service libero when no launcher is known", () => {
    expect(guiCommand(EXE, [], { systemdRun: "systemd-run", unique: "1", cwd: "/" }).args).toContain(
      "--unit=app-libero-1.service",
    );
  });

  it("starts the GUI directly without systemd-run", () => {
    expect(guiCommand(EXE, ["/p/a.prjx"], { desktopId: "x", unique: "1", cwd: "/p" })).toEqual({
      command: EXE,
      args: ["/p/a.prjx"],
    });
  });
});

describe("guiPassEnv", () => {
  it("passes license and Libero variables only", () => {
    expect(
      guiPassEnv({
        PATH: "/bin",
        DISPLAY: ":0",
        LM_LICENSE_FILE: "port@host",
        SNPSLMD_LICENSE_FILE: "port@host",
        LIBERO_TEST: "1",
      }),
    ).toEqual({ LM_LICENSE_FILE: "port@host", SNPSLMD_LICENSE_FILE: "port@host", LIBERO_TEST: "1" });
  });
});

describe("desktop launchers", () => {
  it("reads Exec from the Desktop Entry group only", () => {
    const text = "[Desktop Action new]\nExec=other\n\n[Desktop Entry]\nName=X\nExec=env A=1 /bin/x %f\n";
    expect(desktopExec(text)).toBe("env A=1 /bin/x %f");
    expect(desktopExec("[Desktop Entry]\nName=X\n")).toBeUndefined();
  });

  it("lists the user's folder before the system ones", () => {
    expect(applicationDirs({ XDG_DATA_DIRS: "/a:/b" }, "/home/u")).toEqual([
      "/home/u/.local/share/applications",
      "/a/applications",
      "/b/applications",
    ]);
    expect(applicationDirs({ XDG_DATA_HOME: "/d" }, "/home/u")[0]).toBe("/d/applications");
  });

  it("finds the first launcher whose Exec runs the executable", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-"));
    const user = path.join(root, "user");
    const system = path.join(root, "system");
    await fs.mkdir(user);
    await fs.mkdir(system);
    await fs.writeFile(path.join(user, "editor.desktop"), "[Desktop Entry]\nExec=/usr/bin/editor\n");
    await fs.writeFile(path.join(user, "my-libero.desktop"), `[Desktop Entry]\nExec=env A=1 ${EXE}\n`);
    await fs.writeFile(path.join(system, "vendor-libero.desktop"), `[Desktop Entry]\nExec="${EXE}"\n`);
    await fs.writeFile(path.join(system, "prefix.desktop"), `[Desktop Entry]\nExec=${EXE}_bin\n`);

    expect(await findDesktopId(EXE, [path.join(root, "missing"), user, system])).toBe("my-libero");
    expect(await findDesktopId(EXE, [system])).toBe("vendor-libero");
    expect(await findDesktopId("/other/libero", [user, system])).toBeUndefined();
    await fs.rm(root, { recursive: true });
  });
});

describe("guiEnv", () => {
  it("drops snap and launcher hints and keeps the rest", () => {
    expect(
      guiEnv({
        PATH: "/bin",
        SNAP: "/snap/code/1",
        SNAP_NAME: "code",
        GIO_LAUNCHED_DESKTOP_FILE: "/x/code.desktop",
        GIO_LAUNCHED_DESKTOP_FILE_PID: "3",
        BAMF_DESKTOP_FILE_HINT: "/x/code.desktop",
        DESKTOP_STARTUP_ID: "id",
        LM_LICENSE_FILE: "port@host",
      }),
    ).toEqual({ PATH: "/bin", LM_LICENSE_FILE: "port@host" });
  });
});
