# M2 spike: programming with FlashPro Express

Libero SoC 2026.1 (2026.1.0.17), Linux, owner's project0 (PolarFire SoC, die `PA5SOC250T` in the `.prjx`),
run on copies. **No board or programmer was connected**: everything below is the no-programmer case. Seen
2026-12-12.

Sources checked: the installed Libero help (21.3.46 `export_prog_job`, 21.11 FlashPro Express Tcl Commands)
and FlashPro Express help (`Designer/hlp/FPExpress`, "Running Tcl Scripts from the Command Line").

## Flow

1. Libero job: `export_prog_job` writes `<name>.job` (and `<name>_job.digest`) to
   `designer/<root>/export` by default.
2. `FPExpress SCRIPT:<file>`: `create_job_project` → `get_connected_programmers` →
   `set_programming_action` → `run_selected_actions` → `close_project`.

## Export (`export_prog_job`)

- Worked with job file name `project0`, file type `TRUSTED_FACILITY`, components `{FABRIC SNVM}` and
  format `PPD` (golden file `core/test/golden/export-prog-job.tcl`); output 12 MB `.job`.
- Fails with only "The command 'export_prog_job' failed." (no reason, also inside `catch`) when
  programming data is not up to date (`get_tool_state -name GENERATEPROGRAMMINGFILE` = "Tool has not run
  yet"). The extension adds a hint to build first.
- Copying a project with plain `cp` (new timestamps) did not by itself explain the failure; the copy's
  project had no root module (see below). Copies for spikes now keep timestamps (`cp -a`).

## FlashPro Express batch mode

- `FPExpress SCRIPT:<file>`; same failure behaviour as Libero: an uncaught error gives exit code 1 and
  "Failure when executing Tcl script. [ Line N ]". `catch` works.
- Ran without `LM_LICENSE_FILE`.
- `create_job_project -job_project_location <dir> -job_file <job> -overwrite 1` needs `<dir>` to exist
  ("Folder '…' doesn't exist. [OK]"), then creates `<dir>/<job name>/<job name>.pro` (XML) plus a copy of
  the `.ppd`. Dialog-style messages end in `[OK]`; the log parser drops it.
- The created project is in chain mode: `set_programming_action -action X` without `-name` fails with
  "You must specify the device name parameter … in chain programming mode."
- The device name in the `.pro` is `MPFS250T`, not the `.prjx` die `PA5SOC250T`. The generated script
  reads it from the `.pro` (`<Device type="ACTEL"><Name>`).
- `set_programming_action` accepted VERIFY, ERASE, DEVICE_INFO, READ_IDCODE, VERIFY_DIGEST,
  ENC_DATA_AUTHENTICATION, PROGRAM; an invalid action lists the valid ones for the device:
  DEVICE_INFO, ENC_DATA_AUTHENTICATION, ERASE, PROGRAM, READ_DEVICE_CERTIFICATE, READ_IDCODE, VERIFY,
  VERIFY_DIGEST. The extension offers PROGRAM, VERIFY, ERASE (plan).
- No programmer: `get_connected_programmers` → "Error: No connected programmers";
  `run_selected_actions` → "No programmers found. Please check the programmer connection …".
- A run up to the missing programmer takes about 10 s.

Fixtures: `test/fixtures/2026.1/logs/fpexpress-*.log`, `export-prog-job-*.log` (paths → `/fixture-root`).

## Found on the way

- After the owner's HDL-error test the project had **no root module** (`KEY ActiveRoot` gone). Fixing the
  file did not bring it back; builds then fail with "Please select a root before running this tool."
- `stimulus/clocking_tb.v` gives `build_design_hierarchy` errors ("syntax error near '('" at lines 54, 57).
  `build_design_hierarchy` does not fail on them.

## Still open (needs a board)

- Output of a passing PROGRAM / VERIFY / ERASE, and of a failing one with a board attached.
- Whether `run_selected_actions` without `-name` works with exactly one programmer as documented.
- `get_connected_programmers` output format with a programmer (documented: `{1380217 FP6} {S200XTYQWQ FP5}`).
- How long PROGRAM takes, and what cancelling mid-PROGRAM leaves on the device.
