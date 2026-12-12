import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findList, parseHeaderArgs, parsePrjx, PrjxParseError, splitPathKind, valueRecords } from "../src";
import { fixture } from "./fixtures";

describe("parsePrjx", () => {
  it("reads KEY lines and nested lists", () => {
    const doc = parsePrjx(
      [
        'KEY LIBERO "2026.1"',
        "LIST Outer",
        "a=1",
        'LIST "x::work","f.v"',
        "inner",
        "ENDLIST",
        "ENDLIST",
      ].join("\n"),
    );
    expect(doc.keys.get("LIBERO")).toBe("2026.1");
    const outer = findList(doc, "Outer")!;
    expect(outer.children).toHaveLength(2);
    const inner = findList(outer, "x::work")!;
    expect(inner.args).toEqual(["x::work", "f.v"]);
  });

  it("rejects an unmatched ENDLIST", () => {
    expect(() => parsePrjx("ENDLIST")).toThrow(PrjxParseError);
  });

  it("rejects an unclosed LIST and names it", () => {
    expect(() => parsePrjx("LIST Open\nx")).toThrow(/Open is never closed/);
  });

  it("tolerates CRLF line endings", () => {
    const doc = parsePrjx('KEY A "1"\r\nLIST L\r\nVALUE "x,hdl"\r\nENDLIST\r\n');
    expect(doc.keys.get("A")).toBe("1");
    expect(valueRecords(findList(doc, "L")!)[0]!.value).toBe("x,hdl");
  });

  it.each(["project0/project0.prjx", "project0-linked/project0.prjx", "components/components.prjx"])(
    "parses fixture %s with balanced lists",
    (f) => {
      const doc = parsePrjx(readFileSync(fixture("2026.1", f), "utf8"));
      expect(doc.keys.get("LIBERO")).toBe("2026.1");
      expect(findList(doc, "FileManager")).toBeDefined();
    },
  );
});

describe("valueRecords", () => {
  it("groups attribute lines, keeps repeated PARENT values, and stops at ENDFILE", () => {
    const doc = parsePrjx(
      [
        "LIST FileManager",
        'VALUE "<project>/a.cxf,actgen_cxf"',
        'STATE="utd"',
        'PARENT="p1"',
        'PARENT="p2"',
        "ENDFILE",
        'VALUE "<project>/b.v,hdl"',
        "ENDFILE",
        "ENDLIST",
      ].join("\n"),
    );
    const recs = valueRecords(findList(doc, "FileManager")!);
    expect(recs).toHaveLength(2);
    expect(recs[0]!.attrs.get("PARENT")).toEqual(["p1", "p2"]);
    expect(recs[1]!.attrs.size).toBe(0);
  });
});

describe("helpers", () => {
  it("parseHeaderArgs handles bare and quoted headers", () => {
    expect(parseHeaderArgs("FileManager")).toEqual(["FileManager"]);
    expect(parseHeaderArgs('"a","b","TRUE"')).toEqual(["a", "b", "TRUE"]);
  });
  it("splitPathKind splits at the last comma", () => {
    expect(splitPathKind("<project>/hdl/a,b.v,hdl")).toEqual({ path: "<project>/hdl/a,b.v", kind: "hdl" });
    expect(splitPathKind("constraint/user.sdc")).toEqual({ path: "constraint/user.sdc", kind: "" });
  });
});
