import * as assert from "node:assert";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { LiberoApi } from "../extension";

/** A fake install whose `libero` and `FPExpress` run test-support/fake-libero.js (Linux/macOS shell wrapper). */
function fakeInstall(): string {
  const root = path.join(mkdtempSync(path.join(tmpdir(), "fake-libero-")), "Libero_SoC_2026.1");
  const bin = path.join(root, "Libero_SoC", "Designer", "bin");
  mkdirSync(bin, { recursive: true });
  const js = path.resolve(__dirname, "..", "..", "test-support", "fake-libero.js");
  for (const name of ["libero", "FPExpress"]) {
    const exe = path.join(bin, name);
    writeFileSync(exe, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
    chmodSync(exe, 0o755);
  }
  // A hand-written macro library in Synplify's layout (not copied from Microchip files).
  const lib = path.join(root, "Libero_SoC", "Synplify_Pro", "lib");
  mkdirSync(path.join(lib, "vhd"), { recursive: true });
  mkdirSync(path.join(lib, "generic"));
  writeFileSync(path.join(lib, "vhd", "location.map"), "library PolarFire @ $LIB/generic/fake.vhd;\n");
  writeFileSync(
    path.join(lib, "generic", "fake.v"),
    "module CLKINT(Y, A) /* synthesis syn_black_box */;\n input A;\n output Y;\nendmodule\n",
  );
  writeFileSync(
    path.join(lib, "generic", "fake.vhd"),
    "package COMPONENTS is\nCOMPONENT CLKINT\n  port(A : in STD_LOGIC; Y : out STD_LOGIC);\nEND COMPONENT;\nend COMPONENTS;\n",
  );
  // Hand-written help pages in the shape of the Tcl Command Reference (not copied from Microchip).
  const help = path.join(root, "Libero_SoC", "Designer", "doc", "libero_help");
  mkdirSync(help, { recursive: true });
  const page = (file: string, title: string, body = "") =>
    writeFileSync(
      path.join(help, file),
      `<html><head><title>${title}</title></head><body><main role="main"><h1>${title}</h1>${body}</main></body></html>`,
    );
  page("s3.html", "21.3 Project Manager Tcl Commands");
  page("s6.html", "21.6 Command Tools");
  page(
    "c1.html",
    "21.3.1 run_tool",
    "<pre><code>run_tool -name {tool_name} [-script {path}]</code></pre>" +
      "<table><thead><tr><th>Parameter</th><th>Type</th><th>Description</th></tr></thead><tbody>" +
      "<tr><td>name</td><td>string</td><td>Tool.</td></tr><tr><td>script</td><td>string</td><td>Path.</td></tr>" +
      "</tbody></table>",
  );
  page("t1.html", "21.6.1 SYNTHESIZE");
  page("t2.html", "21.6.2 PLACEROUTE");
  // PDC chapter: the section name sits in a navigation link; examples use -DIRECTION.
  const pdcNav = '<nav><a href="p0.html"><ph class="x">10.1</ph> PDC Commands for PolarFire</a></nav>';
  page("p0.html", "10.1 Introduction", pdcNav);
  page(
    "p1.html",
    "10.1.3.3 set_io",
    pdcNav + "<pre>set_io -port_name &lt;name&gt; [-pin_name &lt;pin&gt;]</pre>",
  );
  page(
    "p2.html",
    "10.1.1 PDC Syntax Conventions",
    pdcNav + "<pre>set_io -port_name A -DIRECTION INPUT</pre>",
  );
  return root;
}

suite("Libero jobs (fake Libero)", function () {
  if (process.platform === "win32") {
    return; // the fake install is a shell script
  }
  let api: LiberoApi;
  const config = () => vscode.workspace.getConfiguration("libero");

  suiteSetup(async () => {
    api = await vscode.extensions.getExtension<LiberoApi>("libero-vscode.libero")!.activate();
    // The fake runs with process.execPath, VS Code's Electron binary; make it behave as Node.
    process.env.ELECTRON_RUN_AS_NODE = "1";
    await config().update("installPath", fakeInstall(), vscode.ConfigurationTarget.Global);
    await api.service.refresh();
  });

  suiteTeardown(async () => {
    await config().update("installPath", undefined, vscode.ConfigurationTarget.Global);
    delete process.env.FAKE_LIBERO_LOG;
    delete process.env.FAKE_LIBERO_FAIL_STEP;
  });

  test("uses the configured install", () => {
    assert.strictEqual(api.service.state.install?.source, "setting");
    assert.strictEqual(api.service.state.versionRelation, "same");
  });

  test("tasks appear for every flow step", async () => {
    const tasks = await vscode.tasks.fetchTasks({ type: "libero" });
    assert.deepStrictEqual(tasks.map((t) => t.name).sort(), [
      "Build to programming file",
      "Export Programming File",
      "Generate Bitstream",
      "Generate FPGA Array Data",
      "Place and Route",
      "Synthesize",
      "Verify Timing",
    ]);
  });

  test("an HDL error in the log reaches the Problems panel", async () => {
    const dir = api.service.state.project!.projectDir;
    const top = path.join(dir, "hdl", "top.v");
    const log = path.join(mkdtempSync(path.join(tmpdir(), "fake-log-")), "log.txt");
    writeFileSync(log, `Error:syntax error near 'reg': ${top}(27)\n`);
    process.env.FAKE_LIBERO_LOG = log;
    process.env.FAKE_LIBERO_FAIL_STEP = "SYNTHESIZE";
    await vscode.commands.executeCommand("libero.synthesize");
    const diags = vscode.languages.getDiagnostics(vscode.Uri.file(top));
    assert.strictEqual(diags.length, 1, JSON.stringify(diags));
    assert.strictEqual(diags[0]!.range.start.line, 26);
    assert.strictEqual(diags[0]!.severity, vscode.DiagnosticSeverity.Error);
    assert.strictEqual(diags[0]!.source, "Libero");
  });

  test("a passing job clears earlier problems", async () => {
    delete process.env.FAKE_LIBERO_LOG;
    delete process.env.FAKE_LIBERO_FAIL_STEP;
    await vscode.commands.executeCommand("libero.synthesize");
    const top = path.join(api.service.state.project!.projectDir, "hdl", "top.v");
    assert.strictEqual(vscode.languages.getDiagnostics(vscode.Uri.file(top)).length, 0);
  });

  test("programming reports a missing programmer", async () => {
    process.env.FAKE_LIBERO_FAIL_STEP = "find-programmer";
    const out = await api.jobs.program({
      title: "Verify MPFS250T",
      spec: { jobFile: "/nowhere/project0.job", device: "MPFS250T", action: "VERIFY" },
    });
    delete process.env.FAKE_LIBERO_FAIL_STEP;
    assert.ok(out.ran);
    assert.strictEqual(out.program.outcome, "no-programmer");
  });

  test("programming passes when every step passes", async () => {
    const out = await api.jobs.program({
      title: "Program MPFS250T",
      spec: { jobFile: "/nowhere/project0.job", device: "MPFS250T", action: "PROGRAM" },
    });
    assert.ok(out.ran);
    assert.strictEqual(out.program.outcome, "passed");
  });

  test("completes a family macro into a full instantiation", async () => {
    await api.hdl.start();
    await api.hdl.update();
    assert.ok(api.hdl.stubs.verilog, "macro stubs were generated");
    const dir = mkdtempSync(path.join(tmpdir(), "hdl-doc-"));
    const file = path.join(dir, "top.v");
    writeFileSync(file, "module top(input a, output y);\n  CLK\nendmodule\n");
    const doc = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(doc);
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      "vscode.executeCompletionItemProvider",
      doc.uri,
      new vscode.Position(1, 5),
    );
    const item = list.items.find((i) => (typeof i.label === "string" ? i.label : i.label.label) === "CLKINT");
    assert.ok(item, `CLKINT offered; got ${list.items.length} items`);
    const text =
      item.insertText instanceof vscode.SnippetString ? item.insertText.value : String(item.insertText);
    assert.strictEqual(text, "CLKINT ${1:CLKINT_0} (\n    .Y(${2}),\n    .A(${3})\n);");
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  });

  test("installs slang-server and VHDL-LS alongside, and leaves the fixture's folder alone", () => {
    // Installed with this extension (extension pack), but not activation dependencies: a
    // download prompt in slang's extension must not hold this extension's activation.
    const own = vscode.extensions.getExtension("libero-vscode.libero")!;
    assert.deepStrictEqual(own.packageJSON.extensionDependencies ?? [], []);
    for (const id of ["hudson-river-trading.vscode-slang", "hbohlin.vhdl-ls"]) {
      assert.ok(vscode.extensions.getExtension(id), `${id} is installed`);
    }
    // Server config files are written only outside extension tests (the fixture is read-only).
    const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
    assert.ok(!existsSync(path.join(root, ".slang")), "no .slang folder in the fixture");
    assert.ok(!existsSync(path.join(root, "vhdl_ls.toml")), "no vhdl_ls.toml in the fixture");
  });

  test("tells new users about the slang-server download in a Get Started walkthrough", async () => {
    const own = vscode.extensions.getExtension("libero-vscode.libero")!;
    const walk = (
      own.packageJSON.contributes.walkthroughs as {
        id: string;
        steps: { id: string; media: { markdown: string } }[];
      }[]
    ).find((w) => w.id === "libero.setup")!;
    assert.ok(walk, "walkthrough contributed");
    assert.deepStrictEqual(
      walk.steps.map((s) => s.id),
      ["installed", "slang", "libero", "project"],
    );
    for (const s of walk.steps) {
      assert.ok(existsSync(path.join(own.extensionPath, s.media.markdown)), `${s.media.markdown} exists`);
    }
    const commands = await vscode.commands.getCommands(true);
    for (const c of ["libero.showSetup", "libero.installSlangServer"]) {
      assert.ok(commands.includes(c), `${c} registered`);
    }
    // The package must ship the language server next to the extension.
    const ignore = readFileSync(path.join(own.extensionPath, ".vscodeignore"), "utf8");
    assert.match(ignore, /^!dist\/server\.js$/m);
  });

  test("reads the Tcl command table, completes run_tool -name and flags a misspelled flag", async () => {
    await api.tcl.update();
    let s = api.tcl.status;
    assert.strictEqual(s.kind, "ready");
    // Help-only at first, or the table cached by an earlier run of this test profile.
    assert.strictEqual(s.kind === "ready" && s.schema.sources.help, true);
    await api.tcl.rebuild(true);
    s = api.tcl.status;
    assert.strictEqual(s.kind, "ready", JSON.stringify(s));
    assert.deepStrictEqual(s.kind === "ready" && s.schema.sources, { dump: true, help: true });

    // A script outside the fixture (never written in place).
    const dir = mkdtempSync(path.join(tmpdir(), "libero-tcl-"));
    const file = path.join(dir, "build.tcl");
    writeFileSync(file, "open_project -file {a.prjx}\nrun_tool -name {}\nrun_tool -nmae SYNTHESIZE\n");
    const doc = await vscode.workspace.openTextDocument(file);
    assert.strictEqual(doc.languageId, "tcl");
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      "vscode.executeCompletionItemProvider",
      doc.uri,
      new vscode.Position(1, 16),
    );
    const labels = list.items.map((i) => (typeof i.label === "string" ? i.label : i.label.label));
    assert.ok(labels.includes("SYNTHESIZE") && labels.includes("PLACEROUTE"), labels.join(", "));

    let diags: vscode.Diagnostic[] = [];
    for (let i = 0; i < 50 && !diags.some((d) => d.message.includes("-nmae")); i++) {
      await new Promise((r) => setTimeout(r, 100));
      diags = vscode.languages.getDiagnostics(doc.uri);
    }
    const flagged = diags.find((d) => d.message.includes("-nmae"));
    assert.ok(flagged, JSON.stringify(diags.map((d) => d.message)));
    assert.match(flagged.message, /Did you mean -name\?/);
    assert.strictEqual(flagged.range.start.line, 2);

    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      doc.uri,
      new vscode.Position(1, 3),
    );
    const hoverText = hovers
      .flatMap((h) => h.contents)
      .map((c) => (typeof c === "string" ? c : c.value))
      .join("\n");
    assert.match(hoverText, /run_tool/);

    // A new, unsaved script: commands are offered from the first word.
    const fresh = await vscode.workspace.openTextDocument({ language: "tcl", content: "run" });
    const freshList = await vscode.commands.executeCommand<vscode.CompletionList>(
      "vscode.executeCompletionItemProvider",
      fresh.uri,
      new vscode.Position(0, 3),
    );
    const freshLabels = freshList.items.map((i) => (typeof i.label === "string" ? i.label : i.label.label));
    assert.ok(freshLabels.includes("run_tool"), freshLabels.join(", "));
    // Plain Tcl commands too.
    assert.ok(freshLabels.includes("foreach"), freshLabels.join(", "));
  });

  test("builds the device database and shows it in the project view", async () => {
    await api.devices.build(true);
    const s = api.devices.status;
    assert.strictEqual(s.kind, "ready", JSON.stringify(s));
    assert.ok(api.devices.database!.pins.length > 0);
    const device = api.tree.rootNodes.find((n) => n.label === "Device")!;
    const dbNode = device.children.find((n) => n.label === "Device database")!;
    assert.match(String(dbNode.description), /user I\/O, 10 banks/);
  });

  test("checks and completes PDC against the device database", async () => {
    if (!api.devices.database) {
      await api.devices.build(true);
    }
    const db = api.devices.database!;
    // The PDC commands come from the (fake) help; rebuild in case an earlier run cached the table.
    await api.tcl.rebuild(true);
    await api.constraints.update();
    const userPins = db.pins.filter((p) => p.ioType && p.bank).map((p) => p.pin);
    assert.ok(userPins.length > 1);
    const [first] = userPins;

    // A PDC file outside the fixture (never written in place): one pin used twice.
    const dir = mkdtempSync(path.join(tmpdir(), "libero-pdc-"));
    const file = path.join(dir, "io.pdc");
    writeFileSync(
      file,
      `set_io -port_name a -pin_name ${first} -DIRECTION INPUT\nset_io -port_name b -pin_name ${first}\nset_io -port_name c -pin_name \n`,
    );
    const doc = await vscode.workspace.openTextDocument(file);
    assert.strictEqual(doc.languageId, "pdc");

    let diags: vscode.Diagnostic[] = [];
    for (let i = 0; i < 50 && !diags.some((d) => d.code === "duplicate-pin"); i++) {
      await new Promise((r) => setTimeout(r, 100));
      diags = vscode.languages.getDiagnostics(doc.uri);
    }
    const dup = diags.filter((d) => d.code === "duplicate-pin");
    assert.strictEqual(dup.length, 2, JSON.stringify(diags.map((d) => d.message)));
    // -DIRECTION is known (the help's PDC examples use it).
    assert.ok(!diags.some((d) => /DIRECTION/.test(d.message)), JSON.stringify(diags.map((d) => d.message)));

    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      "vscode.executeCompletionItemProvider",
      doc.uri,
      new vscode.Position(2, 32),
    );
    const labels = list.items.map((i) => (typeof i.label === "string" ? i.label : i.label.label));
    assert.ok(labels.includes(userPins[1]!), labels.slice(0, 10).join(", "));
    assert.ok(!labels.includes(first!), "a used pin is not offered");
  });
});
