import { describe, expect, it } from "vitest";
import { MANIFEST_HDL, parseManifest } from "../src";

describe("parseManifest", () => {
  it("reads header fields and indented file sections", () => {
    const text = [
      "Microchip Technology Inc. - Microchip Libero Software Release 2026.1 (Version 2026.1.0.17)",
      "",
      "Date      :  Sun Nov 15 08:54:08 2026",
      "Project   :  /p",
      "Component :  CORERESET",
      "Family    :  PolarFireSoC",
      "",
      "",
      `${MANIFEST_HDL}:`,
      "    /p/a.v",
      "    /p/b.v",
      "",
      "Stimulus files for all Simulation tools:",
      "    /p/tb.v",
      "",
      "Constraint files:",
      "    /p/c.sdc",
    ].join("\n");
    const m = parseManifest(text, "/p/m.txt");
    expect(m.component).toBe("CORERESET");
    expect(m.family).toBe("PolarFireSoC");
    expect(m.hdlSources).toEqual(["/p/a.v", "/p/b.v"]);
    expect(m.stimulus).toEqual(["/p/tb.v"]);
    expect(m.constraints).toEqual(["/p/c.sdc"]);
  });
});
