import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  addFileJob,
  associateJob,
  buildJob,
  buildProject,
  exportJobSpec,
  generateProgramScript,
  type ProgramSpec,
  generateJobScript,
  generateProjectScript,
  generateScriptJob,
  setDeviceJob,
  removeFileJob,
  renameFileJob,
  setRootJob,
  checkHdlJob,
  type JobSpec,
} from "../src";
import { fixture } from "./fixtures";

/**
 * Golden files: generated Tcl compared with checked-in expected output (plan, Testing strategy).
 * Regenerate after an intended change with: UPDATE_GOLDEN=1 npx vitest run test/golden.test.ts
 */
const GOLDEN = path.join(__dirname, "golden");
const PRJX = "/work/project0/project0.prjx";
const project = buildProject(readFileSync(fixture("2026.1", "project0", "project0.prjx"), "utf8"), PRJX);
const file = (rel: string) => project.files.find((f) => f.rawPath === `<project>/${rel}`)!;

const cases: Record<string, JobSpec> = {
  "build-to-export": buildJob(PRJX, "project0", "exportProgrammingFile"),
  "build-synthesize": buildJob(PRJX, "project0", "synthesize"),
  "build-place-route-only": buildJob(PRJX, "project0", "placeRoute", { explicitUpstream: false }),
  "add-hdl-import": addFileJob(project, "/work/project0/hdl/new_mod.v", "hdl", "imported"),
  "add-sdc-link": addFileJob(project, "/shared/timing.sdc", "sdc", "linked"),
  "remove-imported": removeFileJob(project, file("hdl/top.v")),
  "rename-imported": renameFileJob(project, file("hdl/top.v"), "top_renamed.v"),
  "set-root": setRootJob(project, { module: "top", library: "work" }),
  "check-hdl": checkHdlJob(project, "/work/project0/hdl/top.v"),
  "associate-pnr": associateJob(project, "placeAndRoute", [
    "/work/project0/constraint/io/top.pdc",
    "/work/project0/constraint/user.sdc",
  ]),
  "associate-clear": associateJob(project, "synthesis", []),
  "export-prog-job": exportJobSpec(project),
  "convert-with-backup": {
    ...buildJob(PRJX, "project0", "synthesize"),
    convert: { backupFile: "/work/backup.zip" },
  },
};

describe("generated jobs match golden files", () => {
  for (const [name, spec] of Object.entries(cases)) {
    it(name, () => {
      const actual = generateJobScript(spec);
      const p = path.join(GOLDEN, `${name}.tcl`);
      if (process.env.UPDATE_GOLDEN || !existsSync(p)) {
        writeFileSync(p, actual);
      }
      expect(actual).toBe(readFileSync(p, "utf8"));
    });
  }
});

const programCases: Record<string, ProgramSpec> = {
  "fpexpress-verify": {
    jobFile: "/work/project0/designer/top/export/project0.job",
    workDir: "/tmp/fpe",
    device: "MPFS250T",
    action: "VERIFY",
  },
  "fpexpress-program-named": {
    jobFile: "/work/project0/designer/top/export/project0.job",
    workDir: "/tmp/fpe",
    device: "MPFS250T",
    action: "PROGRAM",
    programmer: "S200XTYQWQ",
  },
};

describe("generated FlashPro Express scripts match golden files", () => {
  for (const [name, spec] of Object.entries(programCases)) {
    it(name, () => {
      const actual = generateProgramScript(spec);
      const p = path.join(GOLDEN, `${name}.tcl`);
      if (process.env.UPDATE_GOLDEN || !existsSync(p)) {
        writeFileSync(p, actual);
      }
      expect(actual).toBe(readFileSync(p, "utf8"));
    });
  }
});

const projectScripts: Record<string, () => string> = {
  "new-project-linked": () =>
    generateProjectScript({
      name: "blinky",
      scriptPath: "/work/repo/create_blinky.tcl",
      location: "/work/repo/build/blinky",
      device: {
        family: "PolarFireSoC",
        die: "MPFS250T",
        package: "FCVG484",
        speed: "STD",
        coreVoltage: "1.0",
        partRange: "EXT",
      },
      hdl: "VERILOG",
      origin: "linked",
      root: "top",
      files: [
        { path: "/work/repo/hdl/top.v", kind: "hdl" },
        { path: "/work/repo/tb/top_tb.v", kind: "tb_hdl" },
        { path: "/work/repo/constraint/timing.sdc", kind: "sdc" },
        { path: "/work/repo/constraint/io.pdc", kind: "io_pdc" },
        { path: "/shared/ip/attrs.fdc", kind: "net_fdc" },
      ],
    }),
  "new-project-imported": () =>
    generateProjectScript({
      name: "blinky",
      scriptPath: "/work/repo/scripts/create_blinky.tcl",
      location: "/work/repo/build/blinky",
      device: {
        family: "PolarFire",
        die: "MPF100T",
        package: "FCVG484",
        speed: "-1",
        coreVoltage: "",
        partRange: "IND",
      },
      hdl: "VHDL",
      origin: "imported",
      root: "top::work",
      files: [
        { path: "/work/repo/hdl/top.vhd", kind: "hdl" },
        { path: "/work/repo/constraint/timing.sdc", kind: "sdc" },
        { path: "/work/repo/constraint/regions.pdc", kind: "fp_pdc" },
        { path: "/work/repo/constraint/syn.ndc", kind: "ndc" },
      ],
    }),
  "new-project-empty": () =>
    generateProjectScript({
      name: "empty",
      scriptPath: "/work/repo/create_empty.tcl",
      location: "/elsewhere/empty",
      device: {
        family: "RTG4",
        die: "RT4G150",
        package: "1657 CG",
        speed: "STD",
        coreVoltage: "1.2",
        partRange: "MIL",
      },
      hdl: "VERILOG",
      origin: "linked",
      files: [],
    }),
  "new-project-run": () => generateScriptJob("/work/repo/create_blinky.tcl"),
  "set-device": () =>
    generateJobScript(
      setDeviceJob(project, {
        family: "PolarFireSoC",
        die: "MPFS250T",
        package: "FCG1152",
        speed: "STD",
        coreVoltage: "1.05",
        partRange: "EXT",
      }),
    ),
};

describe("generated project scripts match golden files", () => {
  for (const [name, make] of Object.entries(projectScripts)) {
    it(name, () => {
      const actual = make();
      const p = path.join(GOLDEN, `${name}.tcl`);
      if (process.env.UPDATE_GOLDEN || !existsSync(p)) {
        writeFileSync(p, actual);
      }
      expect(actual).toBe(readFileSync(p, "utf8"));
    });
  }
});
