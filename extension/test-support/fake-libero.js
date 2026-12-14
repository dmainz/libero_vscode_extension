/* global __dirname */
// Fake `libero SCRIPT:<job.tcl>` for extension tests. Emulates the generated job frame:
// prints project-open, begin/pass for each ::liberoext_step, then job-done. FAKE_LIBERO_LOG
// names a file whose lines are printed after the first step begins; FAKE_LIBERO_FAIL_STEP
// names a step to fail (then exits 1, as Libero does on an uncaught error). For export_pin_reports
// it copies the report fixture excerpts into the export folder; for dump_tcl_support it writes
// a small command table.
const fs = require("node:fs");
const arg = process.argv.find((a) => /^SCRIPT:/i.test(a));
const script = fs.readFileSync(arg.slice(7), "utf8");
const steps = [...script.matchAll(/^::liberoext_step \{([^}]+)\}/gm)].map((m) => m[1]);
const out = (s) => process.stdout.write(s + "\n");
// Device-database harvest: provide the real report excerpts where export_pin_reports writes.
const reports = /export_pin_reports -export_dir \{([^}]+)\}/.exec(script);
if (reports) {
  const path = require("node:path");
  const dev = path.resolve(__dirname, "..", "..", "test", "fixtures", "2026.1", "device");
  fs.mkdirSync(reports[1], { recursive: true });
  fs.copyFileSync(
    path.join(dev, "pinrpt_boardlayout-excerpt.csv"),
    path.join(reports[1], "liberoext_devscan_pinrpt_boardlayout.csv"),
  );
  fs.copyFileSync(
    path.join(dev, "bankrpt-excerpt.rpt"),
    path.join(reports[1], "liberoext_devscan_bankrpt.rpt"),
  );
}
// Tcl command table: a hand-written dump in the shape of dump_tcl_support's file.
const dump = /dump_tcl_support -file \{([^}]+)\}/.exec(script);
if (dump) {
  fs.writeFileSync(
    dump[1],
    [
      "Syntax:",
      "    [-param \"param\"]* : 'optional, repeatable'",
      "",
      'open_project -file "project file" [-do_backup_on_convert "TRUE | FALSE"]',
      'run_tool -name "tool name" [-script "script to execute"]',
      "build_design_hierarchy ",
      "",
    ].join("\n"),
  );
}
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
