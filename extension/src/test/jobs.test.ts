import * as assert from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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

  test("builds the device database and shows it in the project view", async () => {
    await api.devices.build(true);
    const s = api.devices.status;
    assert.strictEqual(s.kind, "ready", JSON.stringify(s));
    assert.ok(api.devices.database!.pins.length > 0);
    const device = api.tree.rootNodes.find((n) => n.label === "Device")!;
    const dbNode = device.children.find((n) => n.label === "Device database")!;
    assert.match(String(dbNode.description), /user I\/O, 10 banks/);
  });
});
