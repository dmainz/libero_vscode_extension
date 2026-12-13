/* global URL */
import { defineConfig } from "@vscode/test-cli";
import { fileURLToPath } from "node:url";
import { prepareSlangServer } from "./test-support/slang-server.mjs";

await prepareSlangServer(fileURLToPath(new URL("./.vscode-test", import.meta.url)));

export default defineConfig({
  files: "out/test/**/*.test.js",
  // Opened read-only by the tests; the extension never writes project files.
  workspaceFolder: "../test/fixtures/2026.1/project0",
  mocha: { timeout: 20000 },
  // The isolated test profile holds only this extension and its extension pack.
  installExtensions: ["hudson-river-trading.vscode-slang", "hbohlin.vhdl-ls"],
});
