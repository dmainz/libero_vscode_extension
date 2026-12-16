# Libero for VS Code

Work on Microchip Libero SoC projects (PolarFire and PolarFire SoC) from VS Code. Libero runs headless
as the backend; the Libero project (its `.prjx` and folders) stays the source of truth.

> **Installing Libero also installs two extensions, and one of them asks to download a program.**
>
> - **slang** (`hudson-river-trading.vscode-slang`) handles Verilog/SystemVerilog. The first time
>   you open Verilog files, **slang asks to download slang-server**, its language server: about 5 MB
>   from slang-server's GitHub releases, asked once. Choose **Install**. The prompt comes from slang, not Libero.
> - **VHDL-LS** (`hbohlin.vhdl-ls`) handles VHDL. Its server is included, so it downloads nothing.
>
> Without slang-server, the project view, builds, programming and instantiation completion still
> work, but Verilog errors, hover and go-to-definition do not. **Libero: Get Started** (opened
> after install) explains this and has a **Download slang-server** button. If you already have
> slang-server, set `slang.path` and skip the download.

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
- **Instantiation completion** (M4): in a Verilog or VHDL file, type a macro (`CLKINT`) or a
  generated component name (`PF_CCC_C0`) at the start of a line and pick it: a complete instantiation
  with named ports and parameters is inserted. Only the project family's macros are offered, and a
  regenerated component's new ports appear without a reload.
- **HDL editing** (M4) comes from two extensions installed with this one: slang-server
  (Verilog/SystemVerilog) and VHDL-LS. The extension points them at the family's macro
  declarations by writing `.slang/server.json` and, for VHDL projects, `vhdl_ls.toml` in the
  workspace folder. Only its own entries in those files are changed. Macro instances are then
  checked, so a wrong port name is an error, and hover and go-to-definition work on them. On first
  use slang-server's extension asks to download its server (about 5 MB). Completion works without
  it; if the server is still not running 20 seconds after start-up, the Libero extension says what
  is missing and offers the install.

- **Libero Tcl** (M5): in `.tcl` files, completion of Libero commands, their flags and fixed values
  (`run_tool -name {` offers the tool names), a hover with each command's flags, and problems for a
  misspelled flag or value, with a suggestion. The commands come from your Libero install: its help
  for every tool's dialect at once, then Libero's own command table, read in a few seconds from a
  throwaway project and cached per Libero version and family (**Libero: Rebuild Tcl Command
  Table**). A file's dialect is set by a first-line comment, `# libero-tcl: project`, `flashpro`,
  `smarttime`, `smartpower`, `smartdebug`, `derive` or `plain`; without one, it is taken from the
  commands the file uses; a new script gets the project commands until then. Unknown commands are
  reported only with the comment. The scripts Libero writes into the project's own folders are not
  checked. Every Tcl file, generated or not, gets plain Tcl help: core commands and their
  subcommands, the file's own procs, and its variables after `$`.

- **PDC and SDC** (M6): `.pdc` and `.sdc` files get the Libero commands' flags from your installed
  help (PDC from its PolarFire PDC chapter, SDC from SmartTime). In PDC, `set_io -port_name` offers
  the root module's unassigned ports, `-pin_name` the user I/O pins no PDC file uses yet (hover shows
  a pin's function, bank, pair and clock roles), and `-io_std` the standards the pin's bank allows (at
  the bank's voltage for outputs); `set_iobank` offers banks and voltages. In SDC, `get_ports` offers the ports,
  `get_clocks` the clocks, and `get_cells`, `get_pins` and `get_nets` the synthesized netlist's
  names one hierarchy level at a time; names the netlist lacks are flagged while it is newer than
  the HDL. Problems, checked across the project's PDC files: a pin used twice, a pin
  the package does not have, outputs in one bank that need different bank voltages (inputs
  may differ), a
  differential standard without its pair partner, and a clock (from `create_clock` in the SDC files)
  on a pin that is not a clock input, and a `-DIRECTION` that is not `INPUT`, `OUTPUT` or `INOUT` or
  that contradicts the root module (Libero ignores the value; the design's direction counts). Needs the device database (M3).

- **Reports** (M7): after a build, the _Reports_ view in the Libero sidebar shows utilization (each
  resource's used, total and percentage), setup and hold timing (worst slack per clock, the path
  sets with their worst paths, and each expanded path), any violations, and warning counts per
  step. The status bar shows the worst slack and LUT use. Clicking a path or pin opens the HDL line
  of its register, through the synthesized netlist. **Libero: Show Build Summary** opens a page
  with the same figures and the five worst paths. Reports from a GUI build (HTML) and a batch build
  (XML) both work; a report older than the synthesized netlist is marked.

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
