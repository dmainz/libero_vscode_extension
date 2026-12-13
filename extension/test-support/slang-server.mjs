/* global fetch, Buffer */
// Gives the extension-test profile a slang-server binary, so the slang extension (in the
// extension pack) starts its server without asking to download one, as a user would after
// answering that prompt.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";

const VERSION = "0.3.1";
const ASSETS = { "linux-x64": "slang-server-linux-x64.tar.gz" };

/** Downloads the release once into .vscode-test and sets slang.path in the test profile. */
export async function prepareSlangServer(testDir) {
  const asset = ASSETS[`${process.platform}-${process.arch}`];
  if (!asset) {
    throw new Error(`No slang-server release asset configured for ${process.platform}-${process.arch}.`);
  }
  const dir = path.join(testDir, `slang-server-${VERSION}`);
  const exe = path.join(dir, "slang-server");
  if (!existsSync(exe)) {
    mkdirSync(dir, { recursive: true });
    const url = `https://github.com/hudson-trading/slang-server/releases/download/v${VERSION}/${asset}`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Downloading ${url}: HTTP ${res.status}`);
    }
    const tgz = path.join(dir, asset);
    writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
    execFileSync("tar", ["xzf", tgz, "-C", dir]);
  }
  const settingsFile = path.join(testDir, "user-data", "User", "settings.json");
  mkdirSync(path.dirname(settingsFile), { recursive: true });
  let settings = {};
  try {
    settings = JSON.parse(readFileSync(settingsFile, "utf8"));
  } catch {
    settings = {};
  }
  settings["slang.path"] = exe;
  writeFileSync(settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
}
