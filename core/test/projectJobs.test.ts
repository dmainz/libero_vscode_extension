import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildProject,
  canImport,
  kindForFile,
  preferredOrigin,
  renamedPath,
  renameFileJob,
  rootChoicesForFile,
} from "../src";
import { fixture } from "./fixtures";

const load = (dir: string) =>
  buildProject(
    readFileSync(fixture("2026.1", dir, "project0.prjx"), "utf8"),
    path.join("/w", dir, "project0.prjx"),
  );

describe("project job helpers", () => {
  it("prefers import for a project whose own files are imported", () => {
    expect(preferredOrigin(load("project0"))).toBe("imported");
  });
  it("still prefers import when only some files are linked", () => {
    expect(preferredOrigin(load("project0-linked"))).toBe("imported");
  });
  it("guesses kinds from extensions; .pdc is left to the user", () => {
    expect(kindForFile("a.sv")).toBe("hdl");
    expect(kindForFile("tb.vhd", true)).toBe("tb_hdl");
    expect(kindForFile("x.sdc")).toBe("sdc");
    expect(kindForFile("io.pdc")).toBeUndefined();
    expect(canImport("ndc")).toBe(false);
  });
  it("refuses to rename linked files and paths", () => {
    const p = load("project0-linked");
    const linked = p.files.find((f) => f.origin === "linked")!;
    expect(() => renameFileJob(p, linked, "x.v")).toThrow(/linked/);
    const top = p.files.find((f) => f.rawPath === "<project>/hdl/top.v")!;
    expect(() => renameFileJob(p, top, "sub/x.v")).toThrow(/file name/);
    expect(renamedPath(top, "x.v")).toBe(path.join("/w", "project0-linked", "hdl", "x.v"));
  });
});

describe("rootChoicesForFile", () => {
  const project = load("project0");
  it("uses the modules Libero's hierarchy placed in the file", () => {
    const m = project.modules.find((x) => !x.file.includes("component"))!;
    expect(rootChoicesForFile(project, m.file, ["ignored"])).toContainEqual(m.ref);
    expect(rootChoicesForFile(project, m.file, ["ignored"])).not.toContainEqual({
      module: "ignored",
      library: "work",
    });
  });
  it("falls back to the declared names in library work", () => {
    expect(rootChoicesForFile(project, "/elsewhere/new.v", ["a", "b", "a"])).toEqual([
      { module: "a", library: "work" },
      { module: "b", library: "work" },
    ]);
    expect(rootChoicesForFile(project, "/elsewhere/empty.v", [])).toEqual([]);
  });
});
