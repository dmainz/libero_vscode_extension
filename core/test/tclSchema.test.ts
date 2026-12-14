import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildTclSchema,
  dumpLayout,
  generateDumpScript,
  itemValues,
  parseCommandPage,
  parseSupportDump,
  parseSupportEntry,
  readCommandPages,
  sectionDialect,
  TclSchemaCache,
  type Device,
} from "../src";

// Hand-written in the shapes of Libero 2026.1's dump_tcl_support file and help pages
// (docs/spikes/M5-libero-tcl.md). Command and flag names are made up or generic; no text is
// copied from Microchip files.
const DUMP = `Syntax:
    [-param "param"]+ : 'at least one'
    [-param "param"]* : 'optional, repeatable'

go_tool -name "tool name" [-script "script"] [-defvar "var"]* [-quick "TRUE | FALSE"]
check_thing -tool "synthesis | timing | pnr"
pick_files [-file "file"]+ [-mode "new | add | remove"] -module "module"
group_cells -cells "[cells]+"
link_files [-convert "TRUE | FALSE"] \\
        [-folder "path"]* \\
        [-library "library"]
no_args
weird_value -timeout "Timeout in seconds | or not"
go_tool -name "duplicate entry"
`;

function page(title: string, body: string): { title: string; html: string } {
  return {
    title,
    html: `<html><head><title>${title}</title></head><body><nav>menu</nav><main role="main"><h1>${title}</h1>${body}</main></body></html>`,
  };
}

const argTable = (rows: string[][]) =>
  `<table><thead><tr><th>Parameter</th><th>Type</th><th>Description</th></tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`;

const PAGES = [
  page("9.3 Project Manager Tcl Commands", "<p>list</p>"),
  page("9.6 Command Tools", "<p>list</p>"),
  page("9.8 SmartTime Tcl Commands", "<p>list</p>"),
  page("9.11 FlashPro Express Tcl Commands", "<p>list</p>"),
  page("9.13 SmartDebug Tcl Commands", "<p>list</p>"),
  page("9.2 Building a Design Using Tcl", "<p>guide</p>"),
  page(
    "9.3.1 go_tool",
    `<pre><code>go_tool -name {tool_name} \\
   [-script {path} ]</code></pre>` +
      argTable([
        ["tool_name", "string", "Pick one.<ul><li>ALPHA </li><li>BETA</li></ul>"],
        ["script", "string", "A path."],
      ]),
  ),
  page(
    "9.3.2 open_thing",
    "<pre><code>open_thing -file {path} [-backup &quot;TRUE | FALSE&quot;]</code></pre>" +
      argTable([
        ["file", "string", "Path."],
        ["backup", "boolean", "<ul><li>TRUE - keeps a copy first.</li><li>FALSE - does not.</li></ul>"],
      ]),
  ),
  page(
    "9.3.3 set_lang",
    "<pre><code>set_lang -hdl {VHDL | VERILOG}</code></pre>" +
      argTable([["hdl", "string", "<ul><li>VHDL—sets VHDL.</li><li>VERILOG—sets Verilog.</li></ul>"]]),
  ),
  page("9.6.1 ALPHA", "<p>about the tool</p>"),
  page("9.6.2 GAMMA", "<p>about the tool</p>"),
  page(
    "9.8.1 read_constraints",
    "<pre><code>read_constraints [-add] [-scenario name] file</code></pre>" +
      argTable([
        ["add", "None", "Adds."],
        ["scenario", "string", "Name."],
        ["file", "string", "Input."],
      ]),
  ),
  page(
    "9.11.1 open_thing",
    "<pre><code>open_thing -project {path} [-connect TRUE|FALSE]</code></pre>" +
      argTable([
        ["project", "string", "Path."],
        ["connect", "boolean", "Connect."],
      ]),
  ),
  page(
    "9.13.1.1 probe_it*",
    "<pre><code>probe_it -name {n}</code></pre>" + argTable([["name", "string", "N."]]),
  ),
  page("9.2.1 not_a_command", "<pre><code>not_a_command</code></pre>"),
];

describe("Libero Tcl support dump", () => {
  it("reads required, optional, repeatable and list flags", () => {
    const c = parseSupportDump(DUMP);
    expect(c.go_tool!.flags).toEqual([
      { name: "name", required: true, repeat: "once", takesValue: true },
      { name: "script", required: false, repeat: "once", takesValue: true },
      { name: "defvar", required: false, repeat: "many", takesValue: true },
      { name: "quick", required: false, repeat: "once", takesValue: true, values: ["TRUE", "FALSE"] },
    ]);
    expect(c.pick_files!.flags[0]).toMatchObject({ name: "file", required: true, repeat: "atLeastOne" });
    expect(c.check_thing!.flags[0]!.values).toEqual(["synthesis", "timing", "pnr"]);
    expect(c.group_cells!.flags[0]).toMatchObject({ list: true });
  });

  it("joins continued lines and skips the notation key", () => {
    const c = parseSupportDump(DUMP);
    expect(c.link_files!.flags.map((f) => f.name)).toEqual(["convert", "folder", "library"]);
    expect(c.no_args!.flags).toEqual([]);
    expect(c.Syntax).toBeUndefined();
    expect(c.param).toBeUndefined();
  });

  it("keeps placeholders out of enumerations and keeps the first of a repeated entry", () => {
    const c = parseSupportDump(DUMP);
    expect(c.weird_value!.flags[0]!.values).toBeUndefined();
    expect(c.go_tool!.flags).toHaveLength(4);
  });

  it("rejects an entry that does not follow the notation", () => {
    expect(parseSupportEntry('broken [-flag "x"')).toBeUndefined();
    expect(parseSupportEntry('broken -flag "x"]')).toBeUndefined();
  });
});

describe("Libero help Tcl reference", () => {
  it("maps section titles to dialects", () => {
    expect(sectionDialect("Project Manager Tcl Commands")).toBe("project");
    expect(sectionDialect("SmartTime Tcl Commands")).toBe("smarttime");
    expect(sectionDialect("FlashPro Express Tcl Commands")).toBe("flashpro");
    expect(sectionDialect("Command Tools")).toBe("tools");
    expect(sectionDialect("Building a Design Using Tcl")).toBeNull();
  });

  it("takes only the value from an enumeration item", () => {
    expect(itemValues("SYNTHESIZE")).toEqual(["SYNTHESIZE"]);
    expect(itemValues("TRUE - keeps a copy first.")).toEqual(["TRUE"]);
    expect(itemValues("TRUE | true | 1 - Enables it.")).toEqual(["TRUE", "true", "1"]);
    expect(itemValues("VHDL—sets VHDL.")).toEqual(["VHDL"]);
    expect(itemValues("Family A ® : EXT (Extended), IND")).toEqual([]);
  });

  it("reads flags, optional markers, switches, positional arguments and values from a page", () => {
    const c = parseCommandPage(
      "read_constraints",
      PAGES.find((p) => p.title.endsWith("read_constraints"))!.html,
    )!;
    expect(c.flags).toEqual([
      { name: "add", required: false, repeat: "once", takesValue: false },
      { name: "scenario", required: false, repeat: "once", takesValue: true },
    ]);
    expect(c.positional).toEqual(["file"]);
    const o = parseCommandPage("open_thing", PAGES.find((p) => p.title === "9.3.2 open_thing")!.html)!;
    expect(o.flags).toEqual([
      { name: "file", required: true, repeat: "once", takesValue: true },
      { name: "backup", required: false, repeat: "once", takesValue: true, values: ["TRUE", "FALSE"] },
    ]);
  });

  it("sorts commands into dialects, keeping same-named commands apart, and lists the tools", () => {
    const h = readCommandPages(PAGES);
    expect(Object.keys(h.dialects.project!).sort()).toEqual(["go_tool", "open_thing", "set_lang"]);
    expect(h.dialects.project!.open_thing!.flags.map((f) => f.name)).toEqual(["file", "backup"]);
    expect(h.dialects.flashpro!.open_thing!.flags.map((f) => f.name)).toEqual(["project", "connect"]);
    expect(h.dialects.smartdebug!.probe_it).toBeDefined();
    expect(h.dialects.project!.set_lang!.flags[0]!.values).toEqual(["VHDL", "VERILOG"]);
    expect(h.tools).toEqual(["ALPHA", "GAMMA"]);
    expect(h.dialects.project!.not_a_command).toBeUndefined();
  });
});

describe("Tcl schema", () => {
  it("uses the dump for the project dialect, fills placeholder values from the help and the tool list", () => {
    const s = buildTclSchema({
      liberoVersion: "v1",
      family: "FamilyX",
      help: readCommandPages(PAGES),
      dump: parseSupportDump(DUMP.replace("go_tool", "run_tool").replace("go_tool", "run_tool")),
    });
    expect(s.sources).toEqual({ dump: true, help: true });
    const p = s.dialects.project!;
    // Only the dump's commands: help-only project commands are not offered.
    expect(p.set_lang).toBeUndefined();
    expect(p.run_tool!.flags.find((f) => f.name === "name")!.values).toEqual(["ALPHA", "GAMMA"]);
    expect(s.dialects.smarttime!.read_constraints).toBeDefined();
  });

  it("falls back to the help's project sections without a dump", () => {
    const s = buildTclSchema({ liberoVersion: "v1", family: "FamilyX", help: readCommandPages(PAGES) });
    expect(s.sources.dump).toBe(false);
    expect(Object.keys(s.dialects.project!)).toContain("set_lang");
  });

  it("caches per Libero version and family", async () => {
    const cache = new TclSchemaCache(mkdtempSync(path.join(tmpdir(), "tclschema-")));
    const s = buildTclSchema({ liberoVersion: "v1", family: "FamilyX", help: readCommandPages(PAGES) });
    await cache.put(s);
    expect((await cache.get("v1", "familyx"))!.dialects.smarttime).toBeDefined();
    expect(await cache.get("v2", "FamilyX")).toBeUndefined();
    await cache.delete("v1", "FamilyX");
    expect(await cache.get("v1", "FamilyX")).toBeUndefined();
  });

  it("generates a throwaway-project job that dumps the command table and saves nothing", () => {
    const device: Device = {
      family: "FamilyX",
      die: "D1",
      package: "P1",
      speed: "",
      coreVoltage: "",
      partRange: "",
    } as Device;
    const l = dumpLayout("/work");
    const script = generateDumpScript(device, l);
    expect(script).toContain(
      "new_project -name {tclscan} -location {/work/project} -family {FamilyX} -die {D1} -package {P1} -hdl {VERILOG}",
    );
    expect(script).toContain("dump_tcl_support -file {/work/tcl_support.txt}");
    expect(script).toContain("close_project -save 0");
    expect(script).not.toMatch(/save_project/);
  });
});
