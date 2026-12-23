import * as assert from "node:assert";
import * as vscode from "vscode";
import type { LiberoApi } from "../extension";

const EXTENSION_ID = "libero-vscode.libero";

suite("Libero extension (workspace: fixtures/2026.1/project0)", () => {
  let api: LiberoApi;

  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension<LiberoApi>(EXTENSION_ID);
    assert.ok(ext, `extension ${EXTENSION_ID} not found`);
    api = await ext.activate();
  });

  test("registers its commands", async () => {
    const all = await vscode.commands.getCommands(true);
    for (const c of [
      "libero.selectProject",
      "libero.refreshProject",
      "libero.showInstall",
      "libero.openProjectFile",
      "libero.newProject",
      "libero.checkHdlFile",
      "libero.setRootFromFile",
      "libero.recreateProject",
      "libero.changeDevice",
    ]) {
      assert.ok(all.includes(c), `missing command ${c}`);
    }
  });

  test("loads the fixture project as the active project", () => {
    const p = api.service.state.project;
    assert.ok(p, "no active project");
    assert.strictEqual(p.name, "project0");
    assert.strictEqual(p.device.die, "PA5SOC250T");
  });

  test("tree shows device, sources and constraints", () => {
    const labels = api.tree.rootNodes.map((n) => n.label);
    assert.deepStrictEqual(labels.slice(0, 6), [
      "Device",
      "Libero",
      "Root module",
      "HDL sources",
      "Stimulus",
      "Constraints",
    ]);
    const device = api.tree.rootNodes[0]!;
    assert.strictEqual(device.description, "PA5SOC250T fcg1152 -1");
    const constraints = api.tree.rootNodes.find((n) => n.label === "Constraints")!;
    assert.deepStrictEqual(constraints.children.map((n) => n.label).sort(), ["top.pdc", "user.sdc"]);
  });
});
