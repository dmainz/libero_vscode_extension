// Fake `libero SCRIPT:<job.tcl>` for extension tests. Emulates the generated job frame:
// prints project-open, begin/pass for each ::liberoext_step, then job-done. FAKE_LIBERO_LOG
// names a file whose lines are printed after the first step begins; FAKE_LIBERO_FAIL_STEP
// names a step to fail (then exits 1, as Libero does on an uncaught error).
const fs = require("node:fs");
const arg = process.argv.find((a) => /^SCRIPT:/i.test(a));
const script = fs.readFileSync(arg.slice(7), "utf8");
const steps = [...script.matchAll(/^::liberoext_step \{([^}]+)\}/gm)].map((m) => m[1]);
const out = (s) => process.stdout.write(s + "\n");
out("@@LIBEROEXT job-begin");
out("@@LIBEROEXT project-open");
let first = true;
for (const s of steps) {
  out(`@@LIBEROEXT step-begin ${s}`);
  if (first && process.env.FAKE_LIBERO_LOG) {
    process.stdout.write(fs.readFileSync(process.env.FAKE_LIBERO_LOG, "utf8"));
    first = false;
  }
  if (process.env.FAKE_LIBERO_FAIL_STEP === s) {
    out(`@@LIBEROEXT step-fail ${s}`);
    out("Error:  The Execute Script command failed.");
    process.exit(1);
  }
  out(`@@LIBEROEXT step-pass ${s}`);
}
out("@@LIBEROEXT job-done");
