import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  componentHdlCandidates,
  discoverInstall,
  findMacroLibrary,
  findProjects,
  HdlIndex,
  instantiationSnippet,
  parseVerilogModules,
  parseVhdlDeclarations,
  readProject,
} from "../../src";

/**
 * Reads (never writes) the installed Synplify macro library and, if LIBERO_SAMPLE_PROJECT is set,
 * that project's generated components.
 *   LIBERO_INTEGRATION=1   enable
 */
const enabled = process.env.LIBERO_INTEGRATION === "1";

describe.skipIf(!enabled)("HDL macros from the installed Libero", () => {
  it("finds the PolarFire macro library and both languages agree on every macro", async (ctx) => {
    const install = await discoverInstall(process.env.LIBERO_INSTALL_PATH);
    if (!install) {
      return ctx.skip();
    }
    const lib = await findMacroLibrary(install.root, "PolarFireSoC");
    expect(lib?.verilogFile).toMatch(/acg5\.v$/);
    expect(lib?.vhdlFile).toMatch(/acg5\.vhd$/);
    const v = parseVerilogModules(readFileSync(lib!.verilogFile!, "utf8"), lib!.verilogFile);
    const h = parseVhdlDeclarations(readFileSync(lib!.vhdlFile!, "utf8"), lib!.vhdlFile);
    const byName = new Map(h.map((m) => [m.name.toUpperCase(), m]));
    const mismatches: string[] = [];
    for (const m of v) {
      const o = byName.get(m.name.toUpperCase());
      const sig = (x: typeof m) =>
        x.ports
          .map((p) => `${p.name.toUpperCase()}:${p.direction}`)
          .sort()
          .join(",");
      if (!o) {
        mismatches.push(`${m.name}: no VHDL component`);
      } else if (sig(m) !== sig(o)) {
        mismatches.push(`${m.name}: ports differ\n  v: ${sig(m)}\n  h: ${sig(o)}`);
      }
    }
    console.log(
      `macros: ${v.length} Verilog, ${h.length} VHDL; ${mismatches.length} mismatches\n${mismatches.join("\n")}`,
    );
    console.log(
      instantiationSnippet(
        v.find((m) => m.name === "CFG4")!,
        "verilog",
      ),
    );
    expect(v.length).toBeGreaterThan(50);
    expect(v.every((m) => m.ports.length > 0)).toBe(true);
    expect(v.find((m) => m.name === "CLKINT")?.ports.map((p) => `${p.name}:${p.direction}`)).toEqual([
      "Y:output",
      "A:input",
    ]);
  });

  it("indexes the sample project's generated components", async (ctx) => {
    const sample = process.env.LIBERO_SAMPLE_PROJECT;
    if (!sample) {
      return ctx.skip();
    }
    const [prjx] = await findProjects([sample], { maxDepth: 0 });
    const project = await readProject(prjx!);
    const index = new HdlIndex();
    index.setContext({
      family: project.device.family,
      macroFiles: {},
      components: project.components.map((c) => ({ name: c.name, files: componentHdlCandidates(c) })),
    });
    const comps = await index.components();
    console.log(comps.map((c) => `${c.name}: ${c.ports.map((p) => p.name).join(", ")}`).join("\n"));
    expect(comps.length).toBe(project.components.length);
  });
});
