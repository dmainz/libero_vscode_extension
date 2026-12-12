import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { findProjects } from "../src";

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
