# Libero for VS Code

Work on Microchip Libero SoC projects (PolarFire and PolarFire SoC) from VS Code. Libero runs headless
as the backend; the Libero project (its `.prjx` and folders) stays the source of truth.

## Status

- **Project view** (M0): device, files, constraint associations, components, Libero version check.
- **Build** (M1): Synthesize, Place and Route, Verify Timing, Generate FPGA Array Data, Generate Bitstream,
  Export Programming File, and Build to Programming File, as commands and as `libero` tasks. Libero runs
  headless; its log streams to the _Libero Jobs_ output; HDL and Synplify errors go to the Problems panel.
  Jobs can be cancelled.
- **Project edits** (M1): new or existing files (imported or linked, matching the project), remove, rename,
  set root, attach constraint files to Synthesis, Place and Route or Timing Verification. Every change is a
  generated Libero Tcl job; the `.prjx` is never written directly.
- Jobs refuse to run while Libero has the project open, and ask before converting a project saved by an older
  Libero (with a backup).
- **Open in Libero** launches the GUI on the project for configurators.
- **Program Device** (M2): PROGRAM, VERIFY or ERASE with FlashPro Express, using the newest programming job
  in `designer/<root>/export` (offers to export one first). Reports pass, fail, or no programmer found.
  Tested only without a board so far.
- **Device database** (M3): pins, banks, differential pairs, clock inputs and I/O standards for the
  project's device, built once per Libero version and device (about a minute, in a throwaway Libero
  project; your project is not touched) and cached. When the device changes, I/O constraints that no
  longer fit are listed in the Problems panel; saving a PDC file checks it again.

## Settings

| Setting                                   | Meaning                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------ |
| `libero.installPath`                      | Libero install folder or `libero` executable. Empty: search `PATH`, then common locations. |
| `libero.licenseFile`                      | `LM_LICENSE_FILE` for Libero runs, e.g. `1702@myhost`. Empty: inherit the environment.     |
| `libero.export.formats`                   | Programming file formats (default STP, PPD).                                               |
| `libero.export.trustedFacilityComponents` | Components in the exported file (default FABRIC, SNVM).                                    |
| `libero.deviceDatabase.autoBuild`         | Build the device database when missing (default on).                                       |
| `libero.program.programmer`               | FlashPro programmer id. Empty: the only connected one; stops if several are connected.     |

## Requirements

Libero SoC (Linux or Windows) and a license. Tested with 2026.1 on Ubuntu 24.04.
