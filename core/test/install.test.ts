import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { discoverInstall, discoverInstalls, parseLiberoConfig, type DiscoveryHost } from "../src";

const CONFIG = "Release:\n\tLibero SoC 2026.1\nVersion:\n\t2026.1.0.17\nTools Installation Status:\n";

function host(files: Record<string, string>, pathEnv = ""): DiscoveryHost {
  return {
    platform: "linux",
    pathEnv,
    isFile: async (p) => p in files,
    readFile: async (p) => files[p],
    readdir: async (dir) => {
      const names = new Set<string>();
      for (const f of Object.keys(files)) {
        if (f.startsWith(dir + "/")) {
          names.add(f.slice(dir.length + 1).split("/")[0]!);
        }
      }
      return [...names];
    },
  };
}

const R = "/opt/microchip/Libero_SoC_2026.1";
const BIN = `${R}/Libero_SoC/Designer/bin`;
const installed = {
  [`${R}/LiberoConfig.txt`]: CONFIG,
  [`${BIN}/libero`]: "",
  [`${BIN}/FPExpress`]: "",
};

describe("parseLiberoConfig", () => {
  it("reads release and version", () => {
    expect(parseLiberoConfig(CONFIG)).toEqual({ release: "2026.1", version: "2026.1.0.17" });
  });
});

describe("discoverInstall", () => {
  it("finds the default location and reads its version", async () => {
    const i = await discoverInstall(undefined, host(installed));
    expect(i).toEqual({
      root: R,
      libero: `${BIN}/libero`,
      fpExpress: `${BIN}/FPExpress`,
      release: "2026.1",
      version: "2026.1.0.17",
      source: "default-location",
    });
  });

  it("prefers the setting, accepting the install root", async () => {
    const other = "/tools/Libero_SoC_2025.2";
    const files = { ...installed, [`${other}/Libero_SoC/Designer/bin/libero`]: "" };
    const i = await discoverInstall(other, host(files));
    expect(i?.source).toBe("setting");
    expect(i?.release).toBe("2025.2"); // from the folder name: no LiberoConfig.txt
    expect(i?.fpExpress).toBeUndefined();
  });

  it("accepts the executable path as the setting", async () => {
    const i = await discoverInstall(`${BIN}/libero`, host(installed));
    expect(i).toMatchObject({ source: "setting", root: R });
  });

  it("uses PATH before default locations and de-duplicates", async () => {
    const all = await discoverInstalls(undefined, host(installed, `/usr/bin:${BIN}`));
    expect(all.map((i) => i.source)).toEqual(["path"]);
  });

  it("returns undefined when nothing is installed", async () => {
    expect(await discoverInstall("/nope", host({}))).toBeUndefined();
  });

  it("orders several default installs newest first", async () => {
    const old = "/opt/microchip/Libero_SoC_2025.2";
    const files = {
      ...installed,
      [`${old}/LiberoConfig.txt`]: "Release:\n\tLibero SoC 2025.2\nVersion:\n\t2025.2.0.9\n",
      [path.posix.join(old, "Libero_SoC/Designer/bin/libero")]: "",
    };
    const all = await discoverInstalls(undefined, host(files));
    expect(all.map((i) => i.release)).toEqual(["2026.1", "2025.2"]);
  });
});
