import { describe, expect, it } from "vitest";
import { slangConfigEdit, stripJsonc, vhdlLsConfigEdit, type ConfigEdit } from "../src";

const OWNED = "/storage/hdl-stubs";
const STUB = "/storage/hdl-stubs/v2/2026.1.0.17/PolarFireSoC";
const OLD_STUB = "/storage/hdl-stubs/v2/2025.2.0.1/PolarFireSoC";

const written = (e: ConfigEdit): string => {
  expect(e.kind).toBe("write");
  return (e as { text: string }).text;
};

describe("slang-server config", () => {
  it("creates the file with an index entry for the stubs", () => {
    expect(JSON.parse(written(slangConfigEdit(undefined, STUB, OWNED)))).toEqual({
      index: [{ dirs: [STUB] }],
    });
  });

  it("keeps the user's keys and index entries, and replaces an older stub entry", () => {
    const existing = `{
      // user flags
      "flags": "-Wno-unused",
      "index": [ { "dirs": ["/ip/vendor"] }, { "dirs": ["${OLD_STUB}"] }, ],
    }`;
    expect(JSON.parse(written(slangConfigEdit(existing, STUB, OWNED)))).toEqual({
      flags: "-Wno-unused",
      index: [{ dirs: ["/ip/vendor"] }, { dirs: [STUB] }],
    });
  });

  it("leaves a file that already points at the stubs alone", () => {
    const existing = `{ "flags": "x", // keep this comment\n "index": [{ "dirs": ["${STUB}"] }] }`;
    expect(slangConfigEdit(existing, STUB, OWNED)).toEqual({ kind: "unchanged" });
  });

  it("skips a file it cannot read rather than overwrite it", () => {
    expect(slangConfigEdit("{ not json", STUB, OWNED).kind).toBe("skip");
    expect(slangConfigEdit("[1, 2]", STUB, OWNED).kind).toBe("skip");
    expect(slangConfigEdit('{ "index": "x" }', STUB, OWNED).kind).toBe("skip");
  });

  it("strips comments and trailing commas but not inside strings", () => {
    expect(JSON.parse(stripJsonc('{ "a": "http://x//y", /* c */ "b": [1,], }'))).toEqual({
      a: "http://x//y",
      b: [1],
    });
  });
});

describe("VHDL-LS config", () => {
  const LINE = `polarfire.files = ["${STUB}/polarfire.vhd"]`;

  it("creates the file with a managed library entry", () => {
    const text = written(vhdlLsConfigEdit(undefined, "PolarFire", `${STUB}/polarfire.vhd`));
    expect(text.split("\n")).toEqual([
      "[libraries]",
      expect.stringMatching(/^# BEGIN libero-vscode/),
      LINE,
      "# END libero-vscode",
      "",
    ]);
  });

  it("adds the managed lines under the user's [libraries] table and keeps the rest", () => {
    const existing =
      'standard = "2008"\n\n[libraries]\nwork.files = ["hdl/*.vhd"]\n\n[lint]\nunused = "error"\n';
    const text = written(vhdlLsConfigEdit(existing, "PolarFire", `${STUB}/polarfire.vhd`));
    expect(text).toContain("[libraries]\n# BEGIN libero-vscode");
    expect(text).toContain(`${LINE}\n# END libero-vscode\nwork.files = ["hdl/*.vhd"]`);
    expect(text).toMatch(/^standard = "2008"\n/);
    expect(text).toContain('[lint]\nunused = "error"\n');
  });

  it("appends a [libraries] table when the file has none", () => {
    const text = written(vhdlLsConfigEdit('standard = "2008"\n', "PolarFire", `${STUB}/polarfire.vhd`));
    expect(text).toMatch(/^standard = "2008"\n\n\[libraries\]\n# BEGIN/);
  });

  it("replaces only the managed lines on update, and reports no change when current", () => {
    const first = written(vhdlLsConfigEdit(undefined, "PolarFire", `${OLD_STUB}/polarfire.vhd`));
    const user = `${first}\n[lint]\nx = 1\n`;
    const second = written(vhdlLsConfigEdit(user, "PolarFire", `${STUB}/polarfire.vhd`));
    expect(second).toContain(LINE);
    expect(second).not.toContain(OLD_STUB);
    expect(second).toContain("[lint]\nx = 1\n");
    expect(vhdlLsConfigEdit(second, "PolarFire", `${STUB}/polarfire.vhd`)).toEqual({ kind: "unchanged" });
  });

  it("leaves the file alone when the user defines the library themselves", () => {
    expect(vhdlLsConfigEdit('[libraries]\npolarfire.files = ["mine.vhd"]\n', "PolarFire", "x").kind).toBe(
      "skip",
    );
    expect(vhdlLsConfigEdit('[libraries.polarfire]\nfiles = ["mine.vhd"]\n', "PolarFire", "x").kind).toBe(
      "skip",
    );
    expect(vhdlLsConfigEdit('[libraries]\nother.files = ["a.vhd"]\n', "PolarFire", "x").kind).toBe("write");
  });
});
