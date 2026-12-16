import { readBuildSummary } from "@libero/core";
import * as assert from "node:assert";
import { copyFileSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { LiberoApi } from "../extension";
import { buildReportTree, statusText, summaryHtml } from "../reportService";

const REPORTS = path.resolve(__dirname, "..", "..", "..", "test", "fixtures", "2026.1", "reports");

/** A scratch project folder holding a failing build's reports under designer/top. */
function builtProject(): string {
  const root = mkdtempSync(path.join(tmpdir(), "libero-reports-"));
  const d = path.join(root, "designer", "top");
  mkdirSync(d, { recursive: true });
  copyFileSync(
    path.join(REPORTS, "compile-resources.xml"),
    path.join(d, "top_compile_netlist_resources.xml"),
  );
  copyFileSync(path.join(REPORTS, "max-timing-fail.xml"), path.join(d, "top_max_timing_multi_corner.xml"));
  copyFileSync(path.join(REPORTS, "min-timing.xml"), path.join(d, "top_min_timing_multi_corner.xml"));
  copyFileSync(
    path.join(REPORTS, "max-violations.xml"),
    path.join(d, "top_max_timing_violations_multi_corner.xml"),
  );
  return root;
}

suite("Libero reports", () => {
  let api: LiberoApi;

  suiteSetup(async () => {
    api = await vscode.extensions.getExtension<LiberoApi>("libero-vscode.libero")!.activate();
  });

  test("registers the report commands and view", async () => {
    const all = await vscode.commands.getCommands(true);
    for (const c of [
      "libero.showBuildSummary",
      "libero.refreshReports",
      "libero.goToTimingPin",
      "libero.openReport",
    ]) {
      assert.ok(all.includes(c), `missing command ${c}`);
    }
  });

  test("an unbuilt project has no report nodes and an empty summary", async () => {
    const s = await api.reports.update();
    assert.deepStrictEqual(buildReportTree(s), []);
    assert.strictEqual(statusText(s), undefined);
    await api.summary.show();
    assert.match(api.summary.html ?? "", /No build reports yet/);
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  });

  test("a failing build shows worst slack and utilization without opening a report", async () => {
    const s = await readBuildSummary(builtProject(), "top");
    const nodes = buildReportTree(s);
    assert.deepStrictEqual(
      nodes.map((n) => n.label),
      ["Utilization", "Setup (max delay)", "Hold (min delay)", "Setup violations"],
      "no out-of-date row when every report is current",
    );
    assert.match(String(nodes[0]!.description), /^4LUT 0\.0% · DFF 0\.0% · User I\/O 16\.1%/);
    assert.strictEqual(nodes[1]!.description, "worst -0.242 ns");
    const clk = nodes[1]!.children[0]!;
    assert.strictEqual(clk.label, "clk_a");
    assert.match(String(clk.description), /^-0\.242 ns · 625 MHz · slow_lv_ht$/);
    const worst = clk.children[0]!.children[0]!;
    assert.strictEqual(worst.label, "din_r[2]:CLK → acc_Z[31]:D");
    assert.deepStrictEqual(worst.command?.arguments, ["acc_Z[31]:D"]);
    assert.ok(worst.children.some((n) => n.label === "Expanded path"));
    assert.strictEqual(nodes[3]!.description, "3 paths");

    assert.strictEqual(statusText(s), "$(error) -0.242 ns · LUT 0.0%");
    const html = summaryHtml(s, "vscode-resource:");
    assert.match(html, /Worst setup slack/);
    assert.match(html, /class="bad">-0\.242 ns/);
    assert.match(html, /command:libero\.goToTimingPin\?/);
    assert.match(html, /<td>4LUT<\/td><td class="num">104<\/td>/);
  });

  test("reports older than the netlist say so first", async () => {
    const root = builtProject();
    mkdirSync(path.join(root, "synthesis"));
    writeFileSync(path.join(root, "synthesis", "top.vm"), "module top(); endmodule\n");
    const old = new Date(Date.now() - 60_000);
    utimesSync(path.join(root, "designer", "top", "top_max_timing_multi_corner.xml"), old, old);
    utimesSync(path.join(root, "designer", "top", "top_compile_netlist_resources.xml"), old, old);
    const later = new Date(Date.now() + 60_000);
    utimesSync(path.join(root, "designer", "top", "top_min_timing_multi_corner.xml"), later, later);
    const nodes = buildReportTree(await readBuildSummary(root, "top"));
    assert.strictEqual(nodes[0]!.label, "Reports out of date");
    assert.strictEqual(nodes[0]!.description, "2 reports");
    assert.strictEqual(nodes[0]!.collapsibleState, vscode.TreeItemCollapsibleState.Expanded);
    assert.deepStrictEqual(
      nodes[0]!.children.map((n) => [n.label, n.description]),
      [
        ["Utilization", "re-run Place and Route"],
        ["Setup timing", "re-run Verify Timing"],
      ],
    );
    const setup = nodes.find((n) => n.label === "Setup (max delay)")!;
    assert.strictEqual(setup.description, "out of date · worst -0.242 ns");
    assert.strictEqual((setup.iconPath as vscode.ThemeIcon).id, "error");
    assert.ok(!setup.children.some((n) => String(n.label).startsWith("Out of date")));
    const hold = nodes.find((n) => n.label === "Hold (min delay)")!;
    assert.ok(!String(hold.description).startsWith("out of date"));
  });
});
