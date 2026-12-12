import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildDatabase,
  checkIoConstraints,
  DeviceCache,
  generateHarvestScript,
  harvestLayout,
  parseBankReport,
  parseBoardLayoutCsv,
  parseIoStandardPage,
  parsePdcCommands,
  parsePinFunction,
  readIoStandards,
  splitCsvLine,
  type DeviceKey,
  type IoStandardTables,
} from "../src";
import { fixture } from "./fixtures";

// Excerpts of real 2026.1 reports for the owner's device (throwaway project, M3 spike).
const csv = readFileSync(fixture("2026.1", "device", "pinrpt_boardlayout-excerpt.csv"), "utf8");
const bankRpt = readFileSync(fixture("2026.1", "device", "bankrpt-excerpt.rpt"), "utf8");
const key: DeviceKey = {
  liberoVersion: "2026.1.0.17",
  family: "PolarFireSoC",
  die: "PA5SOC250T",
  package: "fcg1152",
};

// Synthetic: same table layout as the help's set_iobank page, made-up short lists. The real
// page is read from the install at run time and never stored here (plan rule).
const helpPage = `<html><head><title>9.9.9 set_iobank</title></head><body>
<table><caption>Table 1. set_iobank Standards</caption>
<tr><th>I/O Types</th><th>Supported I/O Standards</th></tr>
<tr><td>HSIO</td><td>LVCMOS18, LVDS18</td></tr>
<tr><td>GPIO</td><td>LVCMOS33, LVCMOS18,
 LVDS25</td></tr></table>
<table><caption>Table 2. -vcci Values</caption>
<tr><th>Vcci Voltage</th><th>Compatible Standards</th></tr>
<tr><td>3.3V</td><td>LVCMOS33</td></tr>
<tr><td>1.8V</td><td>LVCMOS18, LVDS18, LVDS18</td></tr></table>
</body></html>`;
const io = parseIoStandardPage(helpPage, "help.html") as IoStandardTables;

const db = buildDatabase(key, parseBoardLayoutCsv(csv), parseBankReport(bankRpt), io, {
  pinReport: "p.csv",
  bankReport: "b.rpt",
});

describe("pin report", () => {
  it("reads the header and every pin row, stopping at the legend", () => {
    const r = parseBoardLayoutCsv(csv);
    expect(r.header).toEqual({
      release: "2026.1",
      version: "2026.1.0.17",
      family: "PolarFireSoC",
      die: "MPFS250T",
      package: "FCG1152",
    });
    expect(r.pins).toHaveLength(11);
    expect(r.pins[0]).toMatchObject({
      pin: "A3",
      function: "GPIO173PB1/CLKIN_S_3/CCC_SW_CLKIN_S_3",
      bank: "Bank1",
    });
    expect(r.pins.find((p) => p.pin === "A6")).toMatchObject({
      function: "VDDI1",
      bank: undefined,
      port: undefined,
    });
  });

  it("rejects other files", () => {
    expect(() => parseBoardLayoutCsv("hello")).toThrow(/board-layout/);
  });

  it("splits quoted CSV fields", () => {
    expect(splitCsvLine('a,"b, c","d ""e"""')).toEqual(["a", "b, c", 'd "e"']);
  });
});

describe("bank report", () => {
  it("reads bank type and totals", () => {
    const banks = parseBankReport(bankRpt);
    expect(banks).toHaveLength(10);
    expect(banks[1]).toEqual({
      name: "Bank1",
      vddi: undefined,
      singleIoTotal: 72,
      diffPairTotal: 36,
      type: "GPIO",
    });
    expect(banks[0]!.vddi).toBe("1.80v");
    expect(banks[5]!.type).toBe("MSS_SGMII_IO");
  });

  it("rejects other files", () => {
    expect(() => parseBankReport("nothing")).toThrow(/bank report/);
  });
});

describe("pin functions", () => {
  it("splits user I/O names", () => {
    expect(parsePinFunction("GPIO173PB1/CLKIN_S_3/CCC_SW_CLKIN_S_3")).toEqual({
      ioType: "GPIO",
      pairIndex: 173,
      polarity: "P",
      bankNumber: 1,
      roles: ["CLKIN_S_3", "CCC_SW_CLKIN_S_3"],
    });
    expect(parsePinFunction("MSSIO19B2")).toMatchObject({
      ioType: "MSSIO",
      pairIndex: 19,
      polarity: undefined,
    });
    expect(parsePinFunction("VSS")).toEqual({ roles: [] });
  });
});

describe("device database", () => {
  it("maps banks to pins and finds pairs and clock pins", () => {
    expect(db.reportDevice.die).toBe("MPFS250T");
    expect(db.banks.find((b) => b.name === "Bank1")!.pins.sort()).toEqual(["A2", "A3", "A4", "B2"]);
    expect(db.pairs).toContainEqual({ id: "GPIO173B1", p: "A3", n: "A4", bank: "Bank1" });
    expect(db.pairs).toContainEqual({ id: "HSIO87B0", p: "AE23", n: "AD23", bank: "Bank0" });
    expect(db.pins.find((p) => p.pin === "A3")!.clockRoles).toEqual(["CLKIN_S_3", "CCC_SW_CLKIN_S_3"]);
    expect(db.pins.find((p) => p.pin === "B2")!.clockRoles).toEqual([]);
    expect(db.pins.find((p) => p.pin === "AE23")!.dqs).toBe(true);
  });

  it("attaches I/O standards by bank type and voltage", () => {
    expect(db.banks.find((b) => b.name === "Bank0")!.ioStandards).toEqual(["LVCMOS18", "LVDS18"]);
    expect(db.banks.find((b) => b.name === "Bank2")!.ioStandards).toEqual([]);
    expect(db.ioStandardsByVcci["1.8V"]).toEqual(["LVCMOS18", "LVDS18"]);
  });

  it("round-trips through the cache", async () => {
    const cache = new DeviceCache(mkdtempSync(path.join(os.tmpdir(), "devcache-")));
    expect(await cache.get(key)).toBeUndefined();
    await cache.put(db);
    expect((await cache.get(key))!.pins).toHaveLength(11);
    expect(await cache.get({ ...key, package: "fcvg484" })).toBeUndefined();
    await cache.delete(key);
    expect(await cache.get(key)).toBeUndefined();
  });
});

describe("help tables", () => {
  it("finds the set_iobank page by title and tables", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "help-"));
    writeFileSync(path.join(dir, "a.html"), "<title>1.1 open_project</title>");
    writeFileSync(path.join(dir, "b.html"), helpPage);
    const t = await readIoStandards(dir);
    expect(t?.byBankType.GPIO).toEqual(["LVCMOS33", "LVCMOS18", "LVDS25"]);
    expect(await readIoStandards(dir, ["XYZ"])).toBeUndefined();
    expect(await readIoStandards(path.join(dir, "missing"))).toBeUndefined();
  });
});

describe("constraint fit", () => {
  it("parses continuation lines and upper-case flags (owner's PDC style)", () => {
    const cmds = parsePdcCommands("# c\nset_io -port_name {port1}             \\\n\t-DIRECTION Input\n");
    expect(cmds).toHaveLength(1);
    expect(cmds[0]!.args.get("direction")).toBe("Input");
    expect(cmds[0]!.line).toBe(2);
  });

  // Synthetic PDC lines checked against the real report excerpt.
  it("lists pins, banks and standards that do not fit", () => {
    const pdc = [
      "set_io -port_name {a} -pin_name A3 -io_std LVCMOS33",
      "set_io -port_name {b} -pin_name ZZ99",
      "set_io -port_name {c} -pin_name A6",
      "set_io -port_name {d} -pin_name AE23 -io_std LVCMOS33",
      "set_iobank -bank_name Bank42 -vcci 1.8",
    ].join("\n");
    const issues = checkIoConstraints("io.pdc", pdc, db).map((i) => `${i.line}: ${i.message}`);
    expect(issues).toEqual([
      "2: Pin ZZ99 does not exist on PA5SOC250T fcg1152.",
      "3: Pin A6 is VDDI1, not a user I/O.",
      "4: LVCMOS33 is not available on HSIO bank Bank0 (pin AE23).",
      "5: Bank Bank42 does not exist on PA5SOC250T fcg1152.",
    ]);
  });
});

describe("harvest script", () => {
  it("creates a throwaway project for the project's device", () => {
    const s = generateHarvestScript(
      {
        family: "PolarFireSoC",
        die: "PA5SOC250T",
        package: "fcg1152",
        speed: "-1",
        coreVoltage: "1.05",
        temperatureRange: "EXT",
        partRange: "EXT",
        defaultIoStandard: "LVCMOS18",
      },
      harvestLayout("/tmp/w"),
    );
    expect(s).toContain(
      "new_project -name {devscan} -location {/tmp/w/project} -family {PolarFireSoC} -die {PA5SOC250T} " +
        "-package {fcg1152} -speed {-1} -die_voltage {1.05} -part_range {EXT} -hdl {VERILOG}",
    );
    expect(s).toContain("run_tool -name {SYNTHESIZE}");
    expect(s).toContain("export_pin_reports -export_dir {/tmp/w/reports}");
    expect(s).not.toContain("save_project");
  });
});
