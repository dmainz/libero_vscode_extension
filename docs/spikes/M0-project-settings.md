# M0 spike: how to read project settings

**Decision: Option A — parse the `.prjx` file and project folders directly.** Libero batch mode (Option B)
stays the only way to _change_ a project, and is the fallback reader if a future `.prjx` format cannot be
parsed.

Date: 2026-12-12 · Libero 2026.1 (2026.1.0.17) on Ubuntu 24.04.5

## Why Option A

- The `.prjx` is plain ASCII with a small, regular grammar (below). The reader handles the owner's
  projects and two 33-component PolarFire SoC reference designs (~360 KB each) in milliseconds.
- Option B costs about 8 s per read (measured: `open_project` + `save_project` + `close_project`, exit 0)
  and needs a license checkout.
- Option B is not read-only: opening and saving the project in batch mode changed it (see Side effects).
  A read that writes the project is not acceptable for something that runs on every file change.

## `.prjx` grammar (2026.1)

```
KEY <name> "<value>"                 top-level scalar setting
LIST <name>                          opens a list; lists nest
LIST "<a>","<b>",...                 list with a quoted header (module entries)
ENDLIST
VALUE "<path>,<kind>"                FileManager entry, followed by ATTR="..." lines and ENDFILE
VALUE "<path>,<kind>"                association entry (no attributes, no ENDFILE)
```

| Model field             | Source in `.prjx`                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| Libero release, version | `KEY LIBERO`, `KEY CAPTURE`                                                                                   |
| Device                  | `KEY VendorTechnology_Family/_Die/_Package/_Speed/_DieVoltage/_TEMPR/_PART_RANGE`                             |
| HDL language            | `KEY HDLTechnology`, `VERILOGMODE`, `VHDLMODE`                                                                |
| Root module             | `KEY ActiveRoot "top::work"`                                                                                  |
| Files                   | `LIST FileManager` → `VALUE`, `STATE`, `PARENT` (repeats), `IS_READONLY`                                      |
| Constraint associations | `LIST NewModulesInfo` → `LIST "<root>::work"` → `SynthesisConstraints`, `PNRConstraints`, `TimingConstraints` |
| Components              | FileManager `actgen_cxf` entries at `component/work/<N>/<N>.cxf` + `<N>_manifest.txt`                         |
| Libraries               | `LIST LIBRARIES`                                                                                              |

File kinds seen: `hdl`, `tb_hdl`, `sdc`, `io_pdc`, `fp_pdc`, `actgen_cxf`, `syn_vm`, `syn_sdc`, `so`,
`prj`, `log`, `sim`, `do`.

### Imported vs linked files

Verified by running `create_links` on a scratch copy of `project0`:

- Imported (copied into the project) files are stored as `<project>/relative/path`.
- Linked files are stored as absolute paths.

`<project>` resolves to the folder holding the `.prjx`, not to `KEY ProjectLocation`. `ProjectLocation`
records where the project was last opened and is rewritten when the folder moves.

Not yet covered: `UseRootLocationForLinkedFiles` / `RootLocationForLinkedFiles`. The reader warns when
it is on. A fixture is needed.

### Constraint associations

Projects where no association was ever set have an empty `NewModulesInfo`. After
`organize_tool_files -tool {SYNTHESIZE|PLACEROUTE} ... -module {top::work} -input_type {constraint}`, Libero
writes `LIST "top::work"` with `SynthesisConstraints` / `PNRConstraints` lists. A tool with no files has no
list.

## Batch-mode observations (useful for M1)

- Command: `libero SCRIPT:<file>.tcl`, with `LM_LICENSE_FILE` set. Exit code 0 on success.
- Success marker on stdout: `The Execute Script command succeeded.`
- HDL errors are printed as `Error:<message>: <abs path>(<line>)` (see
  `test/fixtures/2026.1/project0-linked/batch-job.log`). The same project has syntax errors in
  `stimulus/clocking_tb.v` lines 54 and 57.
- stderr was empty on this machine (the Ubuntu `/etc/redhat-release` quirk did not appear).
- `open_project` has three different signatures in the Tcl reference: project manager (`-file`), FlashPro
  Express (`-project`, `-connect_programmers`) and SmartDebug (`-project`). Dialect detection matters (M5).
- The installed help (`Libero_SoC/Designer/doc/libero_help/*.html`) is the full Tcl Command Reference and can
  be searched offline by page title to verify command names and flags.

## Side effects of opening a project in batch mode

Opening and saving `project0` in batch mode, with no other change, also:

- rewrote the Synplify Pro ME profile: `PARAM="-licensetype synplifypro_actel -batch -log synplify.log"` →
  `PARAM=""`, `BATCH=1` → `BATCH=0` (Libero printed "The synthesis profile 'Synplify Pro ME' has been
  activated; the attributes for this Profile have changed")
- cleared `OpenedFileList` (the GUI's open editor tabs)
- updated `TIME=` on every FileManager entry and `KEY ProjectLocation`

M1 must check whether the profile change affects synthesis results and whether the GUI restores it. Record
this in the risks table.

## Libero install

`<root>/LiberoConfig.txt` holds the release and version (`Release:` / `Version:` headings with tab-indented
values). The executables are `<root>/Libero_SoC/Designer/bin/libero` and `.../FPExpress`. Windows layout
is unverified.

## Fixtures

`test/fixtures/2026.1/`:

- `project0/`: the owner's PolarFire SoC project (`.prjx` + component manifests)
- `components/`: the owner's single-component project
- `project0-linked/`: `project0` after the spike job (linked `.v` and `.sdc`, associations set), with the
  scratch path replaced by `/fixture-root`; plus the job log

Missing: a project saved by an older Libero release (needed to test the version-mismatch flag against a real
file), a VHDL project, a Windows-saved project.
