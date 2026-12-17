# M9 spike: new projects (Libero 2026.1)

Checked against Libero SoC 2026.1 (2026.1.0.17) in batch mode, with scratch projects for
PolarFire SoC MPFS250T and PolarFire MPF100T. The license used covers Base-tier parts only, which
showed how Libero reports a part the license does not cover. A four-bit counter with one SDC clock
was created from a generated script and built through Generate Bitstream in batch.

## Where the device list comes from

The New Project wizard's choices are read from the user's install at run time; nothing from it is
stored in this repository.

- `Designer/data/sprp/<family>_pTab_sprp.csv`: one row per orderable part, with part number,
  family, die, package, speed grade, range, license tier and resource counts. Blank rows separate
  dies. PolarFire and PolarFire SoC tables have a `Speed Grades` column; SmartFusion2, IGLOO2 and
  RTG4 tables call it `Speed Grade` and add a `Core Voltage` column. The folder also has tables for
  older families, which the picker leaves out.
- `Designer/data/sysvr.def`: `data NAME 'value'` lines. Two kinds are used:
  - die names: `data <die>_INT '<internal die>'` and `data <internal die>_EXT '<die>'`, e.g. the
    table's `MPFS250T` is stored in the `.prjx` as `PA5SOC250T`;
  - core voltages: `ALL_VOLTAGES` tries `ALL_<internal die>_VOLTAGES`, then the family's list
    (`ALL_PA5SOC_VOLTAGES '1.0 1.05'`), which may depend on the range
    (`ALL_PA5_VOLTAGES '{ALL_PA5_VOLTAGES_%QTEMPR%}|1.0 1.05'`). The picker follows that order;
    anything it cannot resolve gives no voltage choice, and Libero then uses its default.

## new_project

- Takes the part table's names (`-die MPFS250T -package FCVG484`) and stores the internal ones
  (`PA5SOC250T`, `fcvg484`). The internal names are accepted too.
- Checks die, package and range against the license: a part above the license's tier fails with
  `Unable to select die '…'. The die value must be one of the following: …`, listing only the dies
  the license allows. The picker shows each range's license tier so this is not a surprise.
- Does **not** check `-die_voltage`: `1.2` for a 1.0/1.05 V die was stored without a message. The
  picker offers only the listed voltages.
- `-location` must not exist.
- `-use_relative_path 1` fails unless `-linked_files_root_dir_env` names an environment variable
  that holds the root folder. Generated scripts do not use it: linked files are stored as absolute
  paths, which is harmless because the project folder is regenerated, not kept.

## The script and the job

- `create_links`, `import_files`, `build_design_hierarchy`, `set_root` and `organize_tool_files`
  all work right after `new_project` in the same run. `organize_tool_files -tool SYNTHESIZE` takes
  SDC, NDC and FDC files; `PLACEROUTE` takes SDC and PDC files.
- `import_files` has no `-ndc` or `-net_fdc`; those are always linked.
- Imported files land in `hdl/`, `constraint/`, `constraint/io/` and `constraint/fp/`; the
  associations name those copies.
- Run under the job frame as `source {create_<name>.tcl}`, `info script` inside the script is the
  script's own path, so paths written relative to it work from both the extension and
  `libero script:create_<name>.tcl`.
- The project read back by the extension's reader had the device, root, files and associations the
  script set, for both linked and imported files.

## set_device (21.3.87)

Changes die, package, speed, core voltage and range of a saved project in batch mode
(`MPFS250T FCVG484 STD 1.0` → `-1 1.05` was stored). The family cannot change. The help warns that
components and the design flow may need regenerating afterwards.

## What goes into version control

A created project built through Generate Bitstream held 226 MB, all of it generated: `designer/`,
`synthesis/`, `simulation/`, `smartgen/`, `tooldata/`, `component/` (macro stubs), the `.prjx` and
Libero's logs. With linked sources nothing in the project folder needs keeping:

| Keep                                                   | Leave out (git-ignore)                          |
| ------------------------------------------------------ | ----------------------------------------------- |
| `create_<name>.tcl`                                    | the project folder (`build/<name>/` by default) |
| HDL sources, testbenches, SDC, PDC, NDC and FDC files  |                                                 |
| Tcl exported for SmartDesign components and IP, if any |                                                 |

Not covered by the generated script: SmartDesign components and IP cores configured in the Libero
GUI after the project is created live inside the project folder. To keep them, export them to Tcl
from Libero and `source` that Tcl from the script (the pattern Microchip's reference designs use).
