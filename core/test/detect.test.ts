import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { findProjects, findSourceFiles } from "../src";

describe("findProjects", () => {
  const root = mkdtempSync(path.join(tmpdir(), "libero-detect-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("finds .prjx files, skips Libero output and hidden folders, honours depth", async () => {
    const touch = (...p: string[]) => {
      mkdirSync(path.join(root, ...p.slice(0, -1)), { recursive: true });
      writeFileSync(path.join(root, ...p), "");
    };
    touch("a", "a.prjx");
    touch("b", "nested", "b.prjx");
    touch("a", "synthesis", "ignored.prjx");
    touch(".hidden", "h.prjx");
    touch("d1", "d2", "d3", "d4", "deep.prjx");
    const found = (await findProjects([root])).map((p) => path.relative(root, p));
    expect(found).toEqual([path.join("a", "a.prjx"), path.join("b", "nested", "b.prjx")]);
  });
});

describe("findSourceFiles", () => {
  const root = mkdtempSync(path.join(tmpdir(), "libero-sources-"));
  const put = (rel: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), "");
  };
  put("hdl/top.v");
  put("hdl/pkg.VHD");
  put("constraint/io.pdc");
  put("constraint/notes.txt");
  put("tb/top_tb.sv");
  put("build/p1/hdl/copy.v");
  put("old/build/kept.v");
  put("libproj/libproj.prjx");
  put("libproj/hdl/inside.v");
  put(".hidden/x.v");
  put("node_modules/y.v");
  put("ip/synthesis/z.v");
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("lists HDL and constraint files outside build/, Libero projects and output folders", async () => {
    const found = (await findSourceFiles(root)).map((f) => path.relative(root, f).split(path.sep).join("/"));
    expect(found).toEqual([
      "constraint/io.pdc",
      "hdl/pkg.VHD",
      "hdl/top.v",
      "old/build/kept.v",
      "tb/top_tb.sv",
    ]);
  });

  it("stops at the limit", async () => {
    expect(await findSourceFiles(root, { limit: 2 })).toHaveLength(2);
  });

  it("gives nothing for a folder that is itself a Libero project", async () => {
    expect(await findSourceFiles(path.join(root, "libproj"))).toEqual([]);
  });
});
