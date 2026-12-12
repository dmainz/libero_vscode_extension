# M1 spikes: batch jobs, open sessions, killed jobs, file management

Date: 2026-12-12 · Libero 2026.1 (2026.1.0.17) on Ubuntu 24.04.5 · all runs on scratch copies of `project0`

## Results at a glance

| Question                                | Answer (2026.1)                                                                                    |
| --------------------------------------- | -------------------------------------------------------------------------------------------------- |
| How to tell a job succeeded             | Exit code 0 **and** our `@@LIBEROEXT job-done` marker. Not "The Execute Script command succeeded." |
| What an uncaught Tcl error does         | Exit code 1, `Failure when executing Tcl script. [ Line N ]`, no save                              |
| What `catch` returns for a Libero error | An empty message; the reason is only in the log                                                    |
| How to tell a project is open           | `<project>/tooldata/libero.<pid>` exists and the pid is a live Libero process                      |
| What a killed job leaves                | A stale `tooldata/libero.<pid>`; the project opens again; finished steps keep their state          |
| How long libero_bin survives SIGTERM    | More than 5 s; the runner sends SIGKILL after a 15 s grace period                                  |
| Full build time, `project0`             | 204 s for synthesize → bitstream; export 76 s                                                      |

## Success markers

`The Execute Script command succeeded.` is printed in the middle of a job by an internal script that
`GENERATEPROGRAMMINGFILE` runs (see `test/fixtures/2026.1/logs/build-through-export-fail.log`, line 389). The
job then went on and failed. Success is therefore decided by the exit code plus a marker the generated job
prints after `save_project` and `close_project`.

The generated frame (`core/src/libero/job.ts`) wraps each step in `catch` with `@@LIBEROEXT step-begin|pass|fail`
markers, following the pattern of the Tcl reference's HDL to Programming Flow (21.2.1). On a failed step it
optionally saves (build jobs), closes the project, and raises an error so the exit code is 1.

## Open-session detection

- `open_project` creates `<project>/tooldata/libero.<pid>` (content `libero\n1\nlibero,<pid>:<port>:0`).
  `close_project` removes it.
- On Linux, `libero_bin` holds the `.prjx` open as a file descriptor while the project is open.
- Neither is documented. Both were seen in batch mode. The GUI creates the same marker: Libero 2026.1 GUI
  started without arguments, project opened from inside it → `tooldata/libero.<pid>` with the same
  three-line content (`libero,<pid>:<port>:0`), pid = `libero_bin`, which also holds the `.prjx` open.
  `scanSessions` reported it as open (evidence: marker). Seen 2026-12-12.
- `libero <project>.prjx` opens the GUI on that project (used by "Open in Libero"; not in the Tcl
  reference). Confirmed by the owner 2026-12-12. With another GUI already holding the only license seat, the
  new GUI stops at the license dialog instead.

`core/src/libero/session.ts` checks markers (pid alive, and on Linux that the pid's command line names
Libero), then scans `/proc/*/fd` on Linux. Stale markers are reported and left alone: they are Libero's files.

## Killed job

A job was killed with SIGTERM to its process group 15 s into place and route:

- `libero_bin` was still alive 5 s after SIGTERM and exited later. The wrapper exited with 143.
- `tooldata/libero.<pid>` was left behind.
- Libero had already saved the project after synthesis finished, without an explicit `save_project`.
- Reopening worked: SYNTHESIZE "Tool successfully run", PLACEROUTE "Tool has not run yet".

## HDL errors and where they are printed

| Source                           | Shape                                                                                      | Fails the command |
| -------------------------------- | ------------------------------------------------------------------------------------------ | ----------------- |
| `open_project`                   | Nothing for syntax errors; a broken root shows as `Cannot find module named top::work.`    | no                |
| `build_design_hierarchy`         | `Error:syntax error near 'reg': /p/hdl/top.v(27)`                                          | no                |
| `check_hdl -file`                | `Error: 'x' is not declared (VERI-1128) <a href="liberoaction://...">/p/hdl/top.v(40)</a>` | yes               |
| Synplify, `synthesis/<root>.srr` | `@W: CL156 :"/p/hdl/top.v":42:53:42:66\|...`                                               | on `@E`           |

Build jobs start with `build_design_hierarchy`, which reports every file without stopping the job (Libero
itself builds with an erroneous testbench; `project0`'s `clocking_tb.v` has errors on lines 54 and 57).
An undeclared signal in Verilog is only a Synplify warning (implicit net). Synplify warnings are shown only
for the user's own files; Libero's generated `component/syn_comps.v` produces many.

## File management semantics

| Command                                     | Observed                                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------------------- |
| `import_files` on a file inside the project | Registers it in place                                                               |
| `import_files` on a file outside            | Copies it into `hdl/` and registers the copy                                        |
| `create_links`                              | Registers the absolute path (M0)                                                    |
| `delete_files -file`                        | Removes it from the project; the file stays on disk (`-from_disk TRUE` deletes it)  |
| `rename_file -file -target`                 | Registers a copy under the new name next to the old one; the old file stays on disk |
| `organize_tool_files`                       | **Replaces** the tool's list; `-file {}` clears it                                  |
| `set_root -module`                          | Accepts `top` and `top::work`                                                       |

The extension deletes the old file after a successful rename, since `rename_file` leaves it.

## Programming file export

`export_bitstream_file -file_name {project0} -format {STP PPD}` failed with "Failed to export single device
currently secured STAPL file", both with and without `-export_dir`. Adding
`-trusted_facility_file 1 -trusted_facility_file_components {FABRIC SNVM}` (the default-security example in
the Tcl reference) succeeded and wrote `designer/top/export/project0.stp` and `.ppd`. The components are a
setting (`libero.export.trustedFacilityComponents`); SNVM is in the default because Libero adds an sNVM
initialization client to PolarFire SoC designs.

## License

The owner's license has one `ACTEL_BASESOC` seat. The GUI takes it at start-up, so a second GUI shows
"There is no valid Libero license available". Batch jobs do not need that seat: with the GUI holding it,
`open_project` and `run_tool -name SYNTHESIZE` on a copy of project0 still succeeded (Synplify checks out its
own `synplifypro_actel` license). Seen 2026-12-12.

`LM_LICENSE_FILE` is only set by the owner's `run_libero.sh`; there is no `~/.flexlmrc`. A VS Code started
from the desktop does not have it, hence the `libero.licenseFile` setting.

## Synplify profile rewrite (resolved)

Opening the project rewrites the Synplify Pro ME profile in the `.prjx` (`BATCH=1`→`0`, `PARAM` cleared). Not
batch-specific: the GUI made the same change to the owner's project0 (`.prjx` written 8 s after "Open in
Libero", 2026-12-12). The GUI's Project > Tool Profiles > Edit Profile dialog for it shows only Name, Tool
integrator, Version and Location, so these fields are not user settings. Batch synthesis still passes
`-licensetype synplifypro_actel -batch -log synplify.log` to Synplify (`.srr` "Arguments:" line). No restore
needed.

## Still open

- Whether `run_tool` re-runs an up-to-date step or skips it. "Build to programming file" runs every step
  explicitly, as Microchip's flow script does.
- Windows: process-group kill uses `taskkill /T /F`; untested.
