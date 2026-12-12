import { describe, expect, it } from "vitest";
import { tclCommand, tclPath, tclWord } from "../src";

describe("tclWord", () => {
  it("brace-quotes ordinary values, including spaces and $", () => {
    expect(tclWord("a b")).toBe("{a b}");
    expect(tclWord("$x [y]")).toBe("{$x [y]}");
    expect(tclWord("")).toBe("{}");
  });
  it("falls back to escaped double quotes for unbalanced braces or a trailing backslash", () => {
    expect(tclWord("a}b")).toBe('"a\\}b"');
    expect(tclWord("dir\\")).toBe('"dir\\\\"');
  });
});

describe("tclPath / tclCommand", () => {
  it("uses forward slashes", () => {
    expect(tclPath("C:\\work\\top.v")).toBe("{C:/work/top.v}");
  });
  it("renders flags, booleans and repeated flags", () => {
    expect(
      tclCommand("organize_tool_files", [
        ["tool", "PLACEROUTE"],
        ["file", ["/p/a.pdc", "/p/b.sdc"]],
        ["from_disk", false],
      ]),
    ).toBe("organize_tool_files -tool {PLACEROUTE} -file {/p/a.pdc} -file {/p/b.sdc} -from_disk FALSE");
  });
});
