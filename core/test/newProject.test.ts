import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkProjectName,
  choicesFor,
  externalDie,
  familyCode,
  fileOrigin,
  internalDie,
  parsePartTable,
  parseSysDefs,
  partSummary,
  pdcKind,
  readCatalog,
  resolveFolderSetting,
  scriptProject,
  voltagesFor,
  type DeviceCatalog,
} from "../src";

// Hand-written tables in the layout of the install's part tables; part names are made up.
const TABLE_A = `Part Number,Family,Die,Package,Speed Grades,Range,License,4LUT,DFF,User I/Os,Transceiver Lanes

XF100T-1PK484E,FamA,XF100T,PK484,-1,EXT,Base,100000,100000,200,4
XF100T-PK484E,FamA,XF100T,PK484,STD,EXT,Base,100000,100000,200,4
XF100T-PK484I,FamA,XF100T,PK484,STD,IND,Vista,100000,100000,200,4

XF200T-PK900E,FamA,XF200T,PK900,STD,EXT,Base,200000,200000,400,0
`;
const TABLE_B = `Part Number,Family,Die,Package,Speed Grade,Range,Core Voltage,License,4LUT,DFF,User I/Os
YB50-1QF256,FamB,YB50,256 QF,-1,COM,1.2,Base,50000,50000,120
YB50-1QF256I,FamB,YB50,256 QF,-1,IND,1.2,Vista,50000,50000,120
`;
const DEFS = `
data XF100T_INT 'PA9X100T'
data PA9X100T_EXT 'XF100T'
data XF200T_INT 'PA9X200T'
data ALL_PA9X_VOLTAGES_MIL '0.9'
data ALL_PA9X_VOLTAGES '{ALL_PA9X_VOLTAGES_%QTEMPR%}|1.0 1.05'
data ALL_PA9X200T_VOLTAGES '1.05' OVERRIDE
data UNRELATED 'x'
`;

const catalog: DeviceCatalog = {
  parts: [...parsePartTable(TABLE_A), ...parsePartTable(TABLE_B)],
  defs: parseSysDefs(DEFS),
};

describe("part tables", () => {
  it("reads both header spellings and skips blank rows", () => {
    expect(catalog.parts).toHaveLength(6);
    expect(catalog.parts[0]).toMatchObject({
      part: "XF100T-1PK484E",
      family: "FamA",
      die: "XF100T",
      package: "PK484",
      speed: "-1",
      range: "EXT",
      license: "Base",
    });
    expect(catalog.parts[4]).toMatchObject({ speed: "-1", package: "256 QF", coreVoltage: "1.2" });
  });

  it("returns nothing for a table without the part columns", () => {
    expect(parsePartTable("Name,Value\nA,1\n")).toEqual([]);
    expect(parsePartTable("")).toEqual([]);
  });

  it("cascades choices in wizard order", () => {
    expect(choicesFor(catalog, "family", {})).toEqual(["FamA", "FamB"]);
    expect(choicesFor(catalog, "die", { family: "FamA" })).toEqual(["XF100T", "XF200T"]);
    expect(choicesFor(catalog, "package", { family: "FamA", die: "XF100T" })).toEqual(["PK484"]);
    expect(choicesFor(catalog, "speed", { family: "FamA", die: "XF100T", package: "pk484" })).toEqual([
      "-1",
      "STD",
    ]);
    expect(
      choicesFor(catalog, "range", { family: "FamA", die: "XF100T", package: "PK484", speed: "STD" }),
    ).toEqual(["EXT", "IND"]);
    expect(choicesFor(catalog, "range", { family: "FamA", die: "XF100T", speed: "-1" })).toEqual(["EXT"]);
  });

  it("summarises a part's size", () => {
    expect(partSummary(catalog.parts[0]!)).toBe("100,000 LUTs, 200 I/Os, 4 transceivers");
    expect(partSummary(catalog.parts[3]!)).toBe("200,000 LUTs, 400 I/Os");
  });
});

describe("die names and voltages", () => {
  it("maps die names both ways", () => {
    expect(internalDie(catalog, "XF100T")).toBe("PA9X100T");
    expect(externalDie(catalog, "PA9X100T")).toBe("XF100T");
    expect(internalDie(catalog, "NOPE")).toBeUndefined();
    expect(externalDie(catalog, "NOPE")).toBe("NOPE");
  });

  it("derives the family code from an internal die", () => {
    expect(familyCode("PA5SOC250T")).toBe("PA5SOC");
    expect(familyCode("PA4MGL5000")).toBe("PA4MGL");
    expect(familyCode("PA4RT12000")).toBe("PA4RT");
    expect(familyCode("XF100T")).toBeUndefined();
  });

  it("follows Libero's lookup order: die, family by range, family", () => {
    expect(voltagesFor(catalog, "XF200T", "EXT")).toEqual(["1.05"]);
    expect(voltagesFor(catalog, "XF100T", "MIL")).toEqual(["0.9"]);
    expect(voltagesFor(catalog, "XF100T", "EXT")).toEqual(["1.0", "1.05"]);
  });

  it("uses the table's Core Voltage column when it has one", () => {
    expect(voltagesFor(catalog, "YB50", "COM")).toEqual(["1.2"]);
  });

  it("gives no voltages when nothing resolves", () => {
    expect(voltagesFor(catalog, "UNKNOWN", "EXT")).toEqual([]);
    const cyclic: DeviceCatalog = {
      parts: [],
      defs: parseSysDefs("data ALL_PA9Q1_VOLTAGES '{ALL_PA9Q1_VOLTAGES}'\n"),
    };
    expect(voltagesFor(cyclic, "PA9Q1", "EXT")).toEqual([]);
  });
});

describe("new project helpers", () => {
  it("accepts project names Libero accepts", () => {
    expect(checkProjectName("blinky_2")).toBeUndefined();
  });

  it("rejects names with spaces, dashes or a leading digit", () => {
    expect(checkProjectName("my project")).toBeDefined();
    expect(checkProjectName("my-project")).toBeDefined();
    expect(checkProjectName("2fast")).toBeDefined();
    expect(checkProjectName("")).toBeDefined();
  });

  it("classifies a floorplan PDC by its commands", () => {
    expect(pdcKind("define_region -name r1 -type inclusive 0 0 10 10\n")).toBe("fp_pdc");
    expect(pdcKind("# regions\nassign_region r1 u_core\n")).toBe("fp_pdc");
  });

  it("classifies other PDCs as I/O constraints", () => {
    expect(pdcKind("set_io -port_name clk -pin_name A1\n")).toBe("io_pdc");
    expect(pdcKind("# define_region is only mentioned here\n")).toBe("io_pdc");
  });

  it("links the kinds import_files cannot take", () => {
    expect(fileOrigin("sdc", "imported")).toBe("imported");
    expect(fileOrigin("ndc", "imported")).toBe("linked");
    expect(fileOrigin("net_fdc", "imported")).toBe("linked");
    expect(fileOrigin("hdl", "linked")).toBe("linked");
  });

  it("finds the project a script creates from its header", () => {
    const text = "# libero-tcl: project\n# liberoext-project: build/blinky/blinky.prjx\nset root x\n";
    expect(scriptProject("/work/repo/create_blinky.tcl", text)).toBe("/work/repo/build/blinky/blinky.prjx");
  });

  it("ignores scripts without the header, or with it outside a comment", () => {
    expect(scriptProject("/w/a.tcl", "new_project -name a\n")).toBeUndefined();
    expect(scriptProject("/w/a.tcl", 'puts "liberoext-project: x.prjx"\n')).toBeUndefined();
    expect(scriptProject("/w/a.tcl", "# liberoext-project:\n")).toBeUndefined();
  });
});

describe("readCatalog", () => {
  // A made-up part in a family the picker keeps.
  const table = `Part Number,Family,Die,Package,Speed Grades,Range,License\nZZ1-PK1E,PolarFire,ZZ1,PK1,STD,EXT,Base\n`;

  async function install(layout: string[]): Promise<string> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "catalog-"));
    const data = path.join(root, ...layout, "Designer", "data");
    await fs.mkdir(path.join(data, "sprp"), { recursive: true });
    await fs.writeFile(path.join(data, "sprp", "zz_pTab_sprp.csv"), table);
    await fs.writeFile(path.join(data, "sysvr.def"), "data ZZ1_INT 'PA9ZZ1'\n");
    return root;
  }

  it("finds the tables under Libero_SoC/Designer below the install root", async () => {
    const c = await readCatalog(await install(["Libero_SoC"]));
    expect(c.parts.map((p) => p.part)).toEqual(["ZZ1-PK1E"]);
    expect(c.defs.get("ZZ1_INT")).toBe("PA9ZZ1");
  });

  it("finds the tables under Designer directly below the root", async () => {
    const c = await readCatalog(await install([]));
    expect(c.parts.map((p) => p.part)).toEqual(["ZZ1-PK1E"]);
  });

  it("names both places when neither has the tables", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "catalog-"));
    await expect(readCatalog(root)).rejects.toThrow(/Libero_SoC.*Designer.*sprp.* or .*Designer.*sprp/);
  });
});

describe("resolveFolderSetting", () => {
  const ctx = { home: "/home/u", workspaceFolder: "/work/repo" };
  it("expands ~ and ${workspaceFolder} and keeps absolute paths", () => {
    expect(resolveFolderSetting("~/fpga", ctx)).toBe("/home/u/fpga");
    expect(resolveFolderSetting("~", ctx)).toBe("/home/u");
    expect(resolveFolderSetting("${workspaceFolder}/../designs", ctx)).toBe("/work/designs");
    expect(resolveFolderSetting(" /data/fpga/ ", ctx)).toBe("/data/fpga/");
  });
  it("takes a relative path from the first workspace folder", () => {
    expect(resolveFolderSetting("designs", ctx)).toBe("/work/repo/designs");
  });
  it("gives nothing for an empty value or with no workspace to resolve against", () => {
    expect(resolveFolderSetting("", ctx)).toBeUndefined();
    expect(resolveFolderSetting(undefined, ctx)).toBeUndefined();
    expect(resolveFolderSetting("designs", { home: "/home/u" })).toBeUndefined();
    expect(resolveFolderSetting("${workspaceFolder}/x", { home: "/home/u" })).toBeUndefined();
  });
});
