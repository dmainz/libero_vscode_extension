import { describe, expect, it } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { DiagnosticSeverity } from "vscode-languageserver";
import type { TclSchema } from "@libero/core";
import { allCommands, literalValue, tokenize } from "../src/tcl/tokenizer";
import {
  checkTcl,
  detectDialect,
  isGeneratedScript,
  pragmaDialect,
  signature,
  tclCompletions,
  tclHover,
} from "../src/tcl/tclService";
import { TclDocuments } from "../src/tcl/tclDocuments";

// A hand-written schema in the shape the extension builds (command names are generic or made up).
const SCHEMA: TclSchema = {
  format: 1,
  liberoVersion: "v1",
  family: "FamilyX",
  sources: { dump: true, help: true },
  dialects: {
    project: {
      run_tool: {
        name: "run_tool",
        flags: [
          {
            name: "name",
            required: true,
            repeat: "once",
            takesValue: true,
            values: ["SYNTHESIZE", "PLACEROUTE", "VERIFYTIMING"],
          },
          { name: "script", required: false, repeat: "once", takesValue: true },
        ],
      },
      open_project: {
        name: "open_project",
        flags: [
          { name: "file", required: true, repeat: "once", takesValue: true },
          {
            name: "do_backup_on_convert",
            required: false,
            repeat: "once",
            takesValue: true,
            values: ["TRUE", "FALSE"],
          },
        ],
      },
      add_files: {
        name: "add_files",
        flags: [{ name: "file", required: true, repeat: "atLeastOne", takesValue: true }],
      },
      build_design_hierarchy: { name: "build_design_hierarchy", flags: [] },
    },
    flashpro: {
      open_project: {
        name: "open_project",
        flags: [{ name: "project", required: true, repeat: "once", takesValue: true }],
      },
      set_programming_action: {
        name: "set_programming_action",
        flags: [{ name: "action", required: true, repeat: "once", takesValue: true }],
      },
    },
    smarttime: {
      report_timing: {
        name: "report_timing",
        flags: [
          { name: "add", required: false, repeat: "once", takesValue: false },
          { name: "scenario", required: false, repeat: "once", takesValue: true },
        ],
        positional: ["file"],
      },
    },
  },
};

const doc = (text: string, uri = "file:///work/scripts/build.tcl") =>
  TextDocument.create(uri, "tcl", 1, text);

function complete(text: string, dialect: "project" | "flashpro" | "smarttime" = "project") {
  const d = doc(text);
  return tclCompletions(text, SCHEMA.dialects[dialect]!, dialect, (o) => d.positionAt(o));
}

describe("Tcl tokenizer", () => {
  it("splits commands on newlines and semicolons, and skips comments", () => {
    const s = tokenize("# header\nset a 1; puts $a\n  # indented comment\nrun_tool -name {SYNTHESIZE}\n");
    expect(s.commands.map((c) => c.words.map((w) => w.text))).toEqual([
      ["set", "a", "1"],
      ["puts", "$a"],
      ["run_tool", "-name", "{SYNTHESIZE}"],
    ]);
    expect(s.comments.map((c) => c.text)).toEqual(["# header", "# indented comment"]);
  });

  it("keeps braced and quoted words whole, across lines, and follows continuations", () => {
    const s = tokenize('proc f {a b} {\n  puts "x; y"\n}\nopen_project \\\n  -file {a b.prjx}\n');
    expect(s.commands.map((c) => c.words.length)).toEqual([4, 3]);
    expect(literalValue(s.commands[1]!.words[2]!)).toBe("a b.prjx");
  });

  it("finds commands inside brackets, but not inside braces", () => {
    const s = tokenize(
      'set f [open_project -file x]\nset g {run_tool -name X}\nputs "[build_design_hierarchy]"\n',
    );
    const names = allCommands(s).map((c) => c.words[0]!.text);
    expect(names).toEqual(["set", "open_project", "set", "puts", "build_design_hierarchy"]);
  });

  it("reads the bodies of procs, loops and if branches as scripts, but not other braced words", () => {
    const s = tokenize(
      "proc go {n} {\n  run_tool -name $n\n}\n" +
        "if {$a} {\n  build_design_hierarchy\n} elseif {$b} then { open_project -file x } else { puts y }\n" +
        "foreach s {A B} { run_tool -name $s }\n" +
        "catch { close_project }\n" +
        "set data {run_tool -name NOT_A_SCRIPT}\n" +
        "if {[catch {run_tool -name X} err]} { exit 1 }\n",
    );
    const names = allCommands(s).map((c) => c.words[0]!.text);
    expect(names).toEqual([
      "proc",
      "run_tool",
      "if",
      "build_design_hierarchy",
      "open_project",
      "puts",
      "foreach",
      "run_tool",
      "catch",
      "close_project",
      "set",
      "if",
      "catch",
      "run_tool",
      "exit",
    ]);
  });

  it("marks words cut off at the end and treats substitutions as non-literal", () => {
    const s = tokenize("run_tool -name {SYN");
    const w = s.commands[0]!.words[2]!;
    expect(w.closed).toBe(false);
    expect(literalValue(w)).toBe("SYN");
    expect(literalValue(tokenize("set x $y").commands[0]!.words[2]!)).toBeUndefined();
  });
});

describe("Tcl dialect", () => {
  it("reads the pragma, including plain", () => {
    expect(pragmaDialect("# libero-tcl: smarttime\nreport_timing")).toBe("smarttime");
    expect(pragmaDialect("#libero-tcl:FlashPro\n")).toBe("flashpro");
    expect(pragmaDialect("# libero-tcl: plain\n")).toBe("plain");
    expect(pragmaDialect("# libero-tcl: nonsense\n")).toBeUndefined();
    expect(pragmaDialect("\n\n\n\n\n# libero-tcl: project\n")).toBeUndefined();
  });

  it("infers the dialect from commands only one dialect has", () => {
    expect(detectDialect("open_project -file a.prjx\nrun_tool -name SYNTHESIZE\n", SCHEMA)).toEqual({
      dialect: "project",
      source: "inferred",
    });
    expect(
      detectDialect("open_project -project a\nset_programming_action -action PROGRAM\n", SCHEMA).dialect,
    ).toBe("flashpro");
    // open_project alone is in two dialects: no evidence.
    expect(detectDialect("open_project -file a.prjx\n", SCHEMA).dialect).toBeUndefined();
    // Evidence for two dialects: ambiguous, so plain Tcl.
    expect(
      detectDialect("run_tool -name X\nset_programming_action -action P\n", SCHEMA).dialect,
    ).toBeUndefined();
    expect(detectDialect("# libero-tcl: plain\nrun_tool -name X\n", SCHEMA).dialect).toBeUndefined();
  });

  it("leaves Libero's own generated scripts alone unless they carry a pragma", () => {
    expect(isGeneratedScript("/p/designer/top/run_tao.tcl", "/p")).toBe(true);
    expect(isGeneratedScript("/p/synthesis/top_syn.tcl", "/p")).toBe(true);
    expect(isGeneratedScript("/p/constraint/run_synth_check.tcl", "/p")).toBe(true);
    expect(isGeneratedScript("/p/scripts/build.tcl", "/p")).toBe(false);
    expect(isGeneratedScript("/elsewhere/build.tcl", "/p")).toBe(false);
    const docs = new TclDocuments();
    docs.setSchema(SCHEMA, "/p");
    const generated = doc("run_tool -nme SYNTHESIZE\n", "file:///p/designer/top/run_x.tcl");
    expect(docs.diagnostics(generated)).toEqual([]);
    const pragma = doc(
      "# libero-tcl: project\nrun_tool -nme SYNTHESIZE\n",
      "file:///p/designer/top/run_x.tcl",
    );
    expect(docs.diagnostics(pragma)).not.toEqual([]);
  });
});

describe("Tcl completion", () => {
  it("offers the dialect's commands at the start of a command", () => {
    const labels = complete("open_project -file a.prjx\nrun").map((i) => i.label);
    expect(labels).toEqual(expect.arrayContaining(["run_tool", "open_project", "build_design_hierarchy"]));
    expect(complete("set x [bui").map((i) => i.label)).toContain("build_design_hierarchy");
  });

  it("offers the valid step names after run_tool -name, inside braces or bare", () => {
    const braced = complete("run_tool -name {");
    expect(braced.map((i) => i.label)).toEqual(["SYNTHESIZE", "PLACEROUTE", "VERIFYTIMING"]);
    // Replaces only what follows the brace.
    expect(braced[0]!.textEdit).toMatchObject({ range: { start: { character: 16 } }, newText: "SYNTHESIZE" });
    expect(complete("run_tool -name PL").map((i) => i.label)).toContain("PLACEROUTE");
    expect(complete("run_tool -name ").map((i) => i.label)).toContain("SYNTHESIZE");
  });

  it("offers flags not yet used, required first; repeatable flags stay", () => {
    const items = complete("run_tool -name SYNTHESIZE -");
    expect(items.map((i) => i.label)).toEqual(["-script"]);
    expect(complete("run_tool ").map((i) => i.label)).toEqual(["-name", "-script"]);
    expect(complete("add_files -file a -file b ").map((i) => i.label)).toEqual(["-file"]);
  });

  it("completes inside a proc body that is still open", () => {
    expect(complete("proc go {} {\n  run_tool -name {").map((i) => i.label)).toContain("PLACEROUTE");
    expect(complete("foreach s {a b} {\n  run").map((i) => i.label)).toContain("run_tool");
  });

  it("uses the file's dialect for same-named commands", () => {
    expect(complete("open_project ", "flashpro").map((i) => i.label)).toEqual(["-project"]);
    expect(complete("open_project ", "project").map((i) => i.label)).toEqual([
      "-file",
      "-do_backup_on_convert",
    ]);
  });

  it("assists a new script with the project commands before its dialect is known", () => {
    const docs = new TclDocuments();
    docs.setSchema(SCHEMA, "/p");
    const fresh = doc("ru", "untitled:Untitled-1");
    expect(docs.completions(fresh, { line: 0, character: 2 }).map((i) => i.label)).toContain("run_tool");
    const typo = doc("open_project -fle a\n", "untitled:Untitled-1");
    expect(docs.hover(typo, { line: 0, character: 3 })).toBeDefined();
    // Assistance only: no problems until the dialect is known.
    expect(docs.diagnostics(typo)).toEqual([]);
    // Not for plain Tcl or Libero's generated scripts (they get plain Tcl help only).
    const plainLabels = docs
      .completions(doc("# libero-tcl: plain\nru"), { line: 1, character: 2 })
      .map((i) => i.label);
    expect(plainLabels).not.toContain("run_tool");
    const generated = doc("ru", "file:///p/designer/top/run_x.tcl");
    expect(docs.completions(generated, { line: 0, character: 2 }).map((i) => i.label)).not.toContain(
      "run_tool",
    );
  });

  it("offers nothing for a value without a fixed set, or after an unknown command", () => {
    expect(complete("run_tool -script ")).toEqual([]);
    expect(complete("my_proc -")).toEqual([]);
  });
});

describe("Tcl diagnostics", () => {
  const check = (text: string, unknownCommands = false, authoritative = true) =>
    checkTcl(doc(text), SCHEMA.dialects.project!, "project", { authoritative, unknownCommands });

  it("flags a misspelled flag, with a suggestion", () => {
    const d = check("run_tool -nmae SYNTHESIZE\n");
    expect(d.map((x) => x.message)).toContain("'run_tool' has no flag -nmae. Did you mean -name?");
    expect(d.find((x) => x.message.includes("-nmae"))!.severity).toBe(DiagnosticSeverity.Error);
    expect(d.find((x) => x.message.includes("-nmae"))!.range).toEqual({
      start: { line: 0, character: 9 },
      end: { line: 0, character: 14 },
    });
  });

  it("flags a value outside the fixed set, ignoring case and substitutions", () => {
    expect(check("run_tool -name {SYNTHESISE}\n").map((x) => x.message)).toEqual([
      "'SYNTHESISE' is not a value for run_tool -name; did you mean 'SYNTHESIZE'?",
    ]);
    expect(check("run_tool -name synthesize\n")).toEqual([]);
    expect(check("run_tool -name $step\n")).toEqual([]);
    expect(check("run_tool -name [pick_step]\n")).toEqual([]);
    // Any Tcl boolean for a TRUE/FALSE flag (Libero's exported scripts write 1).
    expect(check("open_project -file a.prjx -do_backup_on_convert 1\n")).toEqual([]);
    expect(check("open_project -file a.prjx -do_backup_on_convert maybe\n").map((x) => x.message)).toEqual([
      "'maybe' is not a value for open_project -do_backup_on_convert (TRUE, FALSE).",
    ]);
  });

  it("reports missing required flags, a flag without a value, and a repeated single flag", () => {
    expect(check("run_tool -script x.tcl\n").map((x) => x.message)).toEqual(["'run_tool' needs -name."]);
    expect(check("run_tool -name\n").map((x) => x.message)).toContain("-name needs a value.");
    expect(check("run_tool -name SYNTHESIZE -name PLACEROUTE\n").map((x) => x.message)).toEqual([
      "-name is given more than once.",
    ]);
  });

  it("accepts correct scripts, builtins and the file's own procs", () => {
    const ok =
      'proc step {n} { run_tool -name $n }\nset p "a.prjx"\nopen_project -file $p\nstep SYNTHESIZE\n' +
      "foreach s {SYNTHESIZE PLACEROUTE} { run_tool -name $s }\nbuild_design_hierarchy\n";
    expect(check(ok, true)).toEqual([]);
  });

  it("reports unknown commands only when asked (a pragma), with a suggestion", () => {
    expect(check("run_tol -name SYNTHESIZE\n")).toEqual([]);
    expect(check("run_tol -name SYNTHESIZE\n", true).map((x) => x.message)).toEqual([
      "Libero project Tcl has no command 'run_tol'. Did you mean 'run_tool'?",
    ]);
  });

  it("checks commands inside proc, loop and if bodies", () => {
    const d = check("proc go {} {\n  run_tool -nmae X\n}\nif {1} { run_tool -name PLACEROUT }\n");
    expect(d.map((x) => [x.range.start.line, x.message])).toEqual([
      [1, "'run_tool' has no flag -nmae. Did you mean -name?"],
      [3, "'PLACEROUT' is not a value for run_tool -name; did you mean 'PLACEROUTE'?"],
    ]);
  });

  it("checks commands inside brackets and skips words cut off at the end", () => {
    expect(check("set r [run_tool -nmae X]\n").map((x) => x.message)[0]).toMatch(/no flag -nmae/);
    expect(check("run_tool -nmae {unterminated\n")).toEqual([]);
  });

  it("uses warnings when the flags came only from the help", () => {
    const d = check("run_tool -nmae SYNTHESIZE\n", false, false);
    expect(d.map((x) => x.severity)).toEqual([DiagnosticSeverity.Warning]);
  });
});

describe("Tcl hover", () => {
  it("shows the command's signature", () => {
    const d = doc("run_tool -name SYNTHESIZE\n");
    const h = tclHover(d, 3, SCHEMA.dialects.project!, "project")!;
    expect((h.contents as { value: string }).value).toContain(
      "run_tool -name SYNTHESIZE|PLACEROUTE|VERIFYTIMING [-script …]",
    );
    expect(tclHover(d, 12, SCHEMA.dialects.project!, "project")).toBeUndefined();
  });

  it("writes switches, repeats and positional arguments in the signature", () => {
    expect(signature(SCHEMA.dialects.smarttime!.report_timing!)).toBe(
      "report_timing [-add] [-scenario …] file",
    );
    expect(signature(SCHEMA.dialects.project!.add_files!)).toBe("add_files -file …+");
  });
});

describe("Plain Tcl help (every Tcl file)", () => {
  const docs = new TclDocuments();
  docs.setSchema(SCHEMA, "/p");
  const end = (d: TextDocument) => d.positionAt(d.getText().length);
  const labels = (d: TextDocument) => docs.completions(d, end(d)).map((i) => i.label);

  it("offers core commands and the file's procs, also in plain and generated scripts", () => {
    const text = "proc build_all {top {opt 1}} {}\nfor";
    expect(labels(doc(text))).toEqual(expect.arrayContaining(["foreach", "build_all", "run_tool"]));
    const plain = doc("# libero-tcl: plain\n" + text);
    expect(labels(plain)).toEqual(expect.arrayContaining(["foreach", "build_all"]));
    expect(labels(plain)).not.toContain("run_tool");
    expect(labels(doc(text, "file:///p/designer/top/run_x.tcl"))).toContain("foreach");
  });

  it("offers subcommands after an ensemble", () => {
    expect(labels(doc("set n [string to"))).toEqual(expect.arrayContaining(["tolower", "toupper"]));
    expect(labels(doc("dict "))).toContain("get");
    expect(labels(doc("dict get "))).toEqual([]);
  });

  it("offers the file's variables after $, and no Libero values there", () => {
    const text =
      "set top {top}\nforeach {k v} $pairs {}\nproc go {design {mode fast}} {\n  global env\n  run_tool -name $";
    const got = labels(doc(text));
    expect(got).toEqual(expect.arrayContaining(["top", "k", "v", "design", "mode", "env", "argv"]));
    expect(got).not.toContain("SYNTHESIZE");
    expect(got).not.toContain("foreach");
    // Escaped dollar: not a variable.
    expect(labels(doc("puts \\$t"))).not.toContain("top");
  });

  it("shows hover for core commands and the file's procs; Libero commands keep their own", () => {
    const d = doc("proc go {design} {}\nforeach x {a} {go $x}\nrun_tool -name SYNTHESIZE\n");
    const hover = (line: number, character: number) => {
      const h = docs.hover(d, { line, character });
      return h && typeof h.contents === "object" && "value" in h.contents ? h.contents.value : undefined;
    };
    expect(hover(1, 2)).toMatch(/foreach varList list/);
    expect(hover(1, 17)).toMatch(/proc go \{design\}/);
    expect(hover(2, 2)).toMatch(/Libero project command/);
    expect(hover(1, 9)).toBeUndefined();
  });
});
