import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  activeAssociations,
  addFileJob,
  associateJob,
  buildJob,
  deviceKey,
  discoverInstall,
  generateHarvestScript,
  harvestLayout,
  prepareHarvest,
  readHarvest,
  userIoPins,
  exportJobSpec,
  findProgrammingJobs,
  generateProgramScript,
  programResult,
  findProjects,
  generateJobScript,
  readProject,
  runJob,
  scanSessions,
  setRootJob,
  type JobSpec,
  type LiberoInstall,
  type LiberoProject,
} from "../../src";

/**
 * Real Libero jobs on a COPY of a sample project (plan: never run a job against a fixture in place).
 *   LIBERO_INTEGRATION=1             enable
 *   LIBERO_SAMPLE_PROJECT=<folder>   a Libero project folder to copy (required)
 *   LIBERO_LICENSE_FILE=<value>      passed as LM_LICENSE_FILE (else inherited)
 *   LIBERO_INTEGRATION_FULL=1        also build through to an exported programming file, export a
 *                                    FlashPro Express job and run VERIFY with FlashPro Express (minutes)
 */
const enabled = process.env.LIBERO_INTEGRATION === "1";
const sample = process.env.LIBERO_SAMPLE_PROJECT;
const license = process.env.LIBERO_LICENSE_FILE ?? process.env.LM_LICENSE_FILE;

let install: LiberoInstall | undefined;
let work = "";
let prjx = "";

async function run(spec: JobSpec) {
  return runJob({ install: install!, script: generateJobScript(spec), licenseFile: license });
}
const reload = (): Promise<LiberoProject> => readProject(prjx);

describe.skipIf(!enabled)("Libero integration (real batch jobs)", () => {
  beforeAll(async () => {
    install = await discoverInstall(process.env.LIBERO_INSTALL_PATH);
    if (!install || !sample) {
      console.warn(
        `Skipping Libero integration: ${!install ? "Libero not found" : "LIBERO_SAMPLE_PROJECT not set"}.`,
      );
      return;
    }
    work = mkdtempSync(path.join(tmpdir(), "libero-it-"));
    cpSync(sample, path.join(work, "project"), { recursive: true });
    [prjx] = await findProjects([path.join(work, "project")], { maxDepth: 0 });
  }, 60_000);
  afterAll(() => {
    if (work) {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("adds a new HDL file (import) and Libero lists it", async (ctx) => {
    if (!prjx) {
      return ctx.skip();
    }
    const p = await reload();
    const file = path.join(p.projectDir, "hdl", "it_new_mod.v");
    writeFileSync(file, "module it_new_mod(input wire a, output wire y);\n  assign y = a;\nendmodule\n");
    const r = await run(addFileJob(p, file, "hdl", "imported"));
    expect(r.success, r.log.slice(-2000)).toBe(true);
    expect((await reload()).files.some((f) => f.path === file && f.origin === "imported")).toBe(true);
    expect((await scanSessions(p.projectDir, prjx)).open).toEqual([]);
  }, 180_000);

  it("replaces the place-and-route constraint list", async (ctx) => {
    if (!prjx) {
      return ctx.skip();
    }
    const p = await reload();
    const constraints = p.files.filter((f) => f.category === "constraint").map((f) => f.path);
    const r = await run(associateJob(p, "placeAndRoute", constraints));
    expect(r.success, r.log.slice(-2000)).toBe(true);
    expect(activeAssociations(await reload()).placeAndRoute.sort()).toEqual([...constraints].sort());
  }, 180_000);

  it("a failing job reports failure and leaves the project unsaved", async (ctx) => {
    if (!prjx) {
      return ctx.skip();
    }
    const p = await reload();
    const r = await run(setRootJob(p, { module: "no_such_module_xyz", library: "work" }));
    expect(r.success).toBe(false);
    expect(r.exitCode).not.toBe(0);
    expect(r.parsed.messages.some((m) => m.message.includes("no_such_module_xyz"))).toBe(true);
    expect((await reload()).activeRoot).toEqual(p.activeRoot);
    expect((await scanSessions(p.projectDir, prjx)).open).toEqual([]);
  }, 180_000);

  it("harvests the device database from a throwaway project", async (ctx) => {
    if (!prjx) {
      return ctx.skip();
    }
    const p = await reload();
    const layout = harvestLayout(path.join(work, "devdb"));
    await prepareHarvest(layout);
    const r = await runJob({
      install: install!,
      script: generateHarvestScript(p.device, layout),
      licenseFile: license,
    });
    expect(r.success, r.log.slice(-3000)).toBe(true);
    const db = await readHarvest(layout, deviceKey(install!.version, p.device), install!.root);
    expect(db.pins.length).toBeGreaterThan(0);
    expect(userIoPins(db).length).toBeGreaterThan(0);
    expect(db.pairs.length).toBeGreaterThan(0);
    // I/O standards come from the installed help; PolarFire banks are HSIO and GPIO.
    expect(
      db.banks.some((b) => b.ioStandards.length > 0),
      "no I/O standards read from the help",
    ).toBe(true);
    expect(Object.keys(db.ioStandardsByVcci).length).toBeGreaterThan(0);
  }, 600_000);

  it("synthesizes", async (ctx) => {
    if (!prjx) {
      return ctx.skip();
    }
    const p = await reload();
    const r = await run(buildJob(prjx, p.name, "synthesize"));
    expect(r.success, r.log.slice(-3000)).toBe(true);
    expect(r.parsed.steps.map((s) => s.status)).toEqual(["passed", "passed"]);
  }, 600_000);

  it.skipIf(process.env.LIBERO_INTEGRATION_FULL !== "1")(
    "builds through to an exported programming file",
    async (ctx) => {
      if (!prjx) {
        return ctx.skip();
      }
      const p = await reload();
      const r = await run(buildJob(prjx, p.name, "exportProgrammingFile"));
      expect(r.success, r.log.slice(-3000)).toBe(true);
      expect(r.log).toMatch(/Successfully exported STAPL file/);
    },
    1_800_000,
  );

  it.skipIf(process.env.LIBERO_INTEGRATION_FULL !== "1")(
    "exports a FlashPro Express job and runs VERIFY",
    async (ctx) => {
      if (!prjx || !install?.fpExpress) {
        return ctx.skip();
      }
      const p = await reload();
      const exp = await run(exportJobSpec(p));
      expect(exp.success, exp.log.slice(-3000)).toBe(true);
      const [job] = await findProgrammingJobs(p.projectDir);
      expect(job, "no .job in designer/*/export").toBeDefined();
      const workDir = path.join(work, "fpexpress");
      mkdirSync(workDir);
      const spec = { jobFile: job!.path, workDir, device: p.device.die, action: "VERIFY" as const };
      const r = await runJob({ install, tool: "fpexpress", script: generateProgramScript(spec) });
      const result = programResult(r, spec);
      // Without a board: no-programmer. With one, VERIFY passes only if it holds this design.
      expect(["no-programmer", "passed", "failed"], r.log.slice(-3000)).toContain(result.outcome);
      expect(r.parsed.steps[0]).toEqual({ name: "create-job", status: "passed" });
    },
    600_000,
  );
});
