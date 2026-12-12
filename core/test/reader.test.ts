import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { activeAssociations, buildProject, readProject, toolsForConstraint } from "../src";
import { fixture } from "./fixtures";

const P0 = fixture("2026.1", "project0");
const LINKED = fixture("2026.1", "project0-linked");

describe("readProject: project0 (2026.1, PolarFire SoC)", () => {
  it("reads device, versions, HDL settings and the active root", async () => {
    const p = await readProject(path.join(P0, "project0.prjx"));
    expect(p.name).toBe("project0");
    expect(p.liberoRelease).toBe("2026.1");
    expect(p.liberoVersion).toBe("2026.1.0.17");
    expect(p.device).toEqual({
      family: "PolarFireSoC",
      die: "PA5SOC250T",
      package: "fcg1152",
      speed: "-1",
      coreVoltage: "1.05",
      temperatureRange: "EXT",
      partRange: "EXT",
      defaultIoStandard: "LVCMOS18",
    });
    expect(p.hdl).toEqual({ language: "VERILOG", verilogMode: "SYSTEMVERILOG", vhdlMode: "VHDL2008" });
    expect(p.activeRoot).toEqual({ module: "top", library: "work" });
    expect(p.recordedLocation).toBe("/home/user/Documents/Libero/project0");
  });

  it("resolves <project>/ paths against the folder the .prjx is in, not the recorded location", async () => {
    const p = await readProject(path.join(P0, "project0.prjx"));
    const top = p.files.find((f) => f.rawPath === "<project>/hdl/top.v")!;
    expect(top.path).toBe(path.join(P0, "hdl", "top.v"));
    expect(top).toMatchObject({ kind: "hdl", category: "hdl", origin: "imported", generated: false });
  });

  it("classifies sources, stimulus, constraints and generated files", async () => {
    const p = await readProject(path.join(P0, "project0.prjx"));
    const by = (cat: string) =>
      p.files.filter((f) => f.category === cat).map((f) => path.relative(P0, f.path));
    expect(by("constraint").sort()).toEqual([
      path.join("constraint", "io", "top.pdc"),
      path.join("constraint", "user.sdc"),
    ]);
    expect(by("stimulus")).toEqual([path.join("stimulus", "clocking_tb.v")]);
    const userHdl = p.files.filter((f) => f.category === "hdl" && !f.generated);
    expect(userHdl.map((f) => path.basename(f.path))).toEqual(["top.v"]);
    const ccc = p.files.find((f) => f.rawPath.endsWith("PF_CCC_C0/PF_CCC_C0.v"))!;
    expect(ccc).toMatchObject({ generated: true, readOnly: true });
    expect(p.files.find((f) => f.kind === "syn_vm")!.state).toBe("ood");
  });

  it("lists user components and attaches their manifests", async () => {
    const p = await readProject(path.join(P0, "project0.prjx"));
    expect(p.components.map((c) => c.name)).toEqual(["clocking", "PF_CCC_C0", "PF_CCC_C1"]);
    const clocking = p.components.find((c) => c.name === "clocking")!;
    expect(clocking.manifest?.family).toBe("PolarFireSoC");
    expect(clocking.manifest?.hdlSources).toEqual([
      "/home/user/Documents/Libero/project0/component/work/clocking/clocking.v",
    ]);
  });

  it("reads the design hierarchy's modules", async () => {
    const p = await readProject(path.join(P0, "project0.prjx"));
    const top = p.modules.find((m) => m.ref.module === "top")!;
    expect(top.file).toBe(path.join(P0, "hdl", "top.v"));
    expect(top.children).toEqual(["PF_CCC_C0::work"]);
    expect(p.modules.map((m) => m.ref.module)).toContain("clocking");
  });

  it("has no associations when none were set in Libero", async () => {
    const p = await readProject(path.join(P0, "project0.prjx"));
    expect(p.associations.size).toBe(0);
    expect(activeAssociations(p)).toEqual({ synthesis: [], placeAndRoute: [], timing: [] });
  });
});

describe("readProject: project0-linked (after create_links + organize_tool_files in batch mode)", () => {
  it("marks absolute-path files as linked", async () => {
    const p = await readProject(path.join(LINKED, "project0.prjx"));
    const linked = p.files
      .filter((f) => f.origin === "linked")
      .map((f) => f.path)
      .sort();
    expect(linked).toEqual(["/fixture-root/ext/linked.sdc", "/fixture-root/ext/linked_mod.v"]);
  });

  it("reads per-module constraint associations", async () => {
    const p = await readProject(path.join(LINKED, "project0.prjx"));
    const a = activeAssociations(p);
    expect(a.synthesis).toEqual([
      "/fixture-root/ext/linked.sdc",
      path.join(LINKED, "constraint", "user.sdc"),
    ]);
    expect(a.placeAndRoute).toEqual([
      path.join(LINKED, "constraint", "io", "top.pdc"),
      path.join(LINKED, "constraint", "user.sdc"),
    ]);
    expect(a.timing).toEqual([]);
    expect(toolsForConstraint(p, path.join(LINKED, "constraint", "user.sdc"))).toEqual([
      "synthesis",
      "placeAndRoute",
    ]);
  });
});

describe("readProject: components (2026.1)", () => {
  it("reads a project with one SmartDesign component and no root", async () => {
    const dir = fixture("2026.1", "components");
    const p = await readProject(path.join(dir, "components.prjx"));
    expect(p.components.map((c) => c.name)).toEqual(["sle0"]);
    expect(p.components[0]!.manifest).toBeDefined();
  });
});

describe("buildProject", () => {
  it("warns when linked files use a root location", () => {
    const p = buildProject(
      'KEY UseRootLocationForLinkedFiles "TRUE"\nKEY RootLocationForLinkedFiles "/r"\n',
      "/x/p.prjx",
    );
    expect(p.warnings).toHaveLength(1);
  });
  it("copes with a minimal file", () => {
    const p = buildProject('KEY LIBERO "2025.2"\n', "/x/p.prjx");
    expect(p.files).toEqual([]);
    expect(p.activeRoot).toBeUndefined();
    expect(p.liberoRelease).toBe("2025.2");
  });
});
