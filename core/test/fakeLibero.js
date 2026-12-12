/* global setTimeout */
// Stand-in for `libero SCRIPT:<file>` in runner tests. Reads the script and acts on
// "#FAKE" directives: #FAKE exit <n>, #FAKE sleep <ms>, #FAKE stderr <text>, #FAKE ignore-term.
// Everything else that looks like `puts "..."` is echoed.
const fs = require("node:fs");
const arg = process.argv.find((a) => a.startsWith("SCRIPT:"));
const script = fs.readFileSync(arg.slice(7), "utf8");
let exitCode = 0;
const actions = [];
for (const line of script.split("\n")) {
  const d = /^#FAKE (\S+)\s*(.*)$/.exec(line.trim());
  if (d) {
    actions.push([d[1], d[2]]);
    continue;
  }
  const p = /^\s*puts "(.*)"\s*$/.exec(line);
  if (p) {
    actions.push(["out", p[1]]);
  }
}
(async () => {
  for (const [a, v] of actions) {
    if (a === "out") process.stdout.write(v + "\n");
    else if (a === "stderr") process.stderr.write(v + "\n");
    else if (a === "exit") exitCode = Number(v);
    else if (a === "ignore-term") process.on("SIGTERM", () => {});
    else if (a === "sleep") await new Promise((r) => setTimeout(r, Number(v)));
  }
  process.exit(exitCode);
})();
