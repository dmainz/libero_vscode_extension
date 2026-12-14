import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildTclSchema,
  discoverInstall,
  dumpLayout,
  generateDumpScript,
  helpDirOf,
  readDump,
  readHelpCommands,
  readProject,
  runJob,
  type HelpCommands,
  type LiberoInstall,
} from "../../src";

/**
 * The Tcl schema sources in the real install (opt-in; read-only for the install and the sample).
 *   LIBERO_INTEGRATION=1             enable
 *   LIBERO_SAMPLE_PROJECT=<folder>   its device is used for the throwaway project (only read)
 *   LIBERO_LICENSE_FILE=<value>      passed as LM_LICENSE_FILE (else inherited)
 * Expected values were checked against Libero 2026.1 (docs/spikes/M5-libero-tcl.md).
 */
const enabled = process.env.LIBERO_INTEGRATION === "1";
const sample = process.env.LIBERO_SAMPLE_PROJECT;
const license = process.env.LIBERO_LICENSE_FILE ?? process.env.LM_LICENSE_FILE;

let install: LiberoInstall | undefined;
let help: HelpCommands | undefined;
let work = "";

describe.skipIf(!enabled)("Libero Tcl schema sources (real install)", () => {
  beforeAll(async () => {
    install = await discoverInstall(process.env.LIBERO_INSTALL_PATH);
    if (install) {
      help = await readHelpCommands(helpDirOf(install.root));
      work = mkdtempSync(path.join(tmpdir(), "libero-tcl-it-"));
    }
  }, 60_000);
  afterAll(() => {
    if (work) {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("reads every dialect from the installed help", (ctx) => {
    if (!help) {
      return ctx.skip();
    }
    const d = help.dialects;
    const count = (x?: object) => Object.keys(x ?? {}).length;
    console.log(
      "help commands:",
      Object.fromEntries(Object.entries(d).map(([k, v]) => [k, count(v)])),
      "tools:",
      help.tools.length,
    );
    expect(count(d.project)).toBeGreaterThan(150);
    expect(count(d.smarttime)).toBeGreaterThan(50);
    expect(count(d.flashpro)).toBeGreaterThan(20);
    expect(count(d.smartdebug)).toBeGreaterThan(50);
    expect(d.project!.open_project!.flags.map((f) => f.name)).toContain("do_backup_on_convert");
    expect(d.flashpro!.open_project!.flags.map((f) => f.name)).toContain("connect_programmers");
    expect(d.project!.run_tool!.flags.find((f) => f.name === "name")!.values).toContain("PLACEROUTE");
    expect(d.smarttime!.create_clock).toBeDefined();
    expect(help.tools).toEqual(expect.arrayContaining(["SYNTHESIZE", "PLACEROUTE", "VERIFYTIMING"]));
  });

  it("dumps the project dialect from a throwaway project and merges it", async (ctx) => {
    if (!install || !help || !sample) {
      return ctx.skip();
    }
    const { findProjects } = await import("../../src");
    const [prjx] = await findProjects([sample], { maxDepth: 0 });
    const device = (await readProject(prjx!)).device;
    const l = dumpLayout(path.join(work, "dump"));
    mkdirSync(l.workDir, { recursive: true });
    const started = Date.now();
    const r = await runJob({ install, script: generateDumpScript(device, l), licenseFile: license });
    expect(r.success, r.log.slice(-2000)).toBe(true);
    const dump = await readDump(l);
    console.log("dump commands:", Object.keys(dump).length, "in", Date.now() - started, "ms");
    expect(Object.keys(dump).length).toBeGreaterThan(300);
    expect(dump.sd_create_scalar_port).toBeDefined();
    expect(dump.check_pdc_constraints!.flags[0]!.values).toContain("synthesis");
    const s = buildTclSchema({ liberoVersion: install.version, family: device.family, help, dump });
    const runTool = s.dialects.project!.run_tool!;
    expect(runTool.flags.find((f) => f.name === "name")!.values).toContain("SYNTHESIZE");
    expect(runTool.flags.find((f) => f.name === "script")!.required).toBe(false);
  }, 180_000);
});
