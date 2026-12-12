import { defineConfig } from "@vscode/test-cli";

export default defineConfig({
  files: "out/test/**/*.test.js",
  // Opened read-only by the tests; the extension never writes project files.
  workspaceFolder: "../test/fixtures/2026.1/project0",
  mocha: { timeout: 20000 },
  launchArgs: ["--disable-extensions"],
});
