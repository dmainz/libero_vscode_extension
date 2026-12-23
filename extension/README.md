# Libero for VS Code

Work on Microchip Libero SoC projects (PolarFire and PolarFire SoC) from VS Code: build, program,
and edit HDL, Tcl and constraints with completion and checks drawn from your own Libero install.
Libero runs headless as the backend, and the Libero project (its `.prjx` and folders) stays the
source of truth. The project still opens in the Libero GUI after anything this extension does.

This is an independent project. It is not made or supported by Microchip. Libero, PolarFire and
FlashPro are Microchip's names for their products.

## Setup

1. **Install Libero SoC and its license.** The extension uses your install for every build and
   reads its help and macro libraries at run time. Nothing from Microchip ships with the extension.
2. **Open the folder that holds your project's `.prjx`** (or a parent folder). The _Libero Project_
   view in the Libero sidebar shows the device, files, constraint associations and components. With
   several projects in the workspace, **Libero: Select Active Project** picks one.
3. **Check that Libero was found**: **Libero: Show Libero Install**. If it was not, set
   `libero.installPath` to the install folder (the one holding `LiberoConfig.txt`, such as
   `/opt/microchip/Libero_SoC_2026.1`) or to the `libero` executable.
4. **License**: if VS Code is not started from a shell that sets `LM_LICENSE_FILE`, set
   `libero.licenseFile` (for example `1702@licenseserver`).
5. **Wait about a minute the first time** while the device database is built for your device (a
   progress notification shows it). It runs Libero on a throwaway project in a temporary folder;
   your project is not touched. It is cached per Libero version and device.
6. **Verilog users: allow the slang-server download** when the slang extension asks (see below).

**Libero: Get Started** walks through finding Libero, opening a project and the slang-server download.

### Extensions installed alongside

Installing this extension also installs two HDL extensions, and one of them asks to download a
program:

- **slang** (`hudson-river-trading.vscode-slang`) handles Verilog and SystemVerilog. The first time
  you open Verilog files, **slang asks to download slang-server**, its language server: about 5 MB
  from slang-server's GitHub releases, asked once. Choose **Install**. The prompt comes from slang,
  not from this extension.
- **VHDL-LS** (`hbohlin.vhdl-ls`) handles VHDL. Its server is included, so it downloads nothing.

Without slang-server, the project view, builds, programming and instantiation completion still
work, but Verilog errors, hover and go-to-definition do not. **Libero: Get Started** has a
**Download slang-server** button. If you already have slang-server, set `slang.path` and skip the
download.

## Features

- **New Project**: **Libero: New Project…** asks for the project name and where it goes, then
  picks the device the way Libero's New Project wizard does (family, die, package, speed grade,
  temperature range, core voltage; each range shows the license tier it needs), the folder's
  sources and constraints to link or import, the HDL language and the root module. It writes
  `create_<name>.tcl` in the chosen folder and runs it to create the project in `build/<name>/`
  there. The folder can be a new one, `<name>/` in a place you choose (the project starts with no
  files), a workspace folder, or another existing folder; set `libero.newProject.folder` to always
  use a new folder in one place and skip the question. A project created outside the workspace is
  offered for opening. Keep the script in version control and leave `build/` out (the extension
  offers to add it to `.gitignore`); **Libero: Recreate Project from Script…** deletes the project
  folder, after asking, and builds it again from the script. You can also run the script yourself
  with `libero script:create_<name>.tcl`.
- **Change Device…** changes die, package, speed grade, range or core voltage of the open project
  (not its family) through Libero's `set_device`.
- **Project view**: device, files, constraint associations, components, and a check that the
  project's Libero version matches your install.
- **Build**: Synthesize, Place and Route, Verify Timing, Generate FPGA Array Data, Generate
  Bitstream, Export Programming File, and Build to Programming File, as commands and as `libero`
  tasks. Libero's log streams to the _Libero Jobs_ output; HDL and Synplify errors go to the
  Problems panel. Jobs can be cancelled.
- **Project edits**: new or existing files (imported or linked, as the project does), remove,
  rename, set the root module, and attach constraint files to Synthesis, Place and Route or Timing
  Verification. Every change is a generated Libero Tcl job; the `.prjx` is never written directly.
  Right-click an HDL file (Explorer, editor or Project view) for **Check HDL File** (Libero's
  `check_hdl`; errors go to Problems) and **Set as Root Module**.
- **Safety**: jobs refuse to run while the Libero GUI has the project open, and ask before
  converting a project saved by an older Libero (with a backup archive first).
- **Open in Libero** opens the GUI on the project, for the configurators and SmartDesign.
- **Program Device**: PROGRAM, VERIFY or ERASE with FlashPro Express, using the newest programming
  job in `designer/<root>/export` (offers to export one first). Reports pass, fail, or no programmer
  found.
- **Instantiation completion**: in a Verilog or VHDL file, type a macro (`CLKINT`) or a generated
  component name (`PF_CCC_C0`) at the start of a line and pick it to insert a complete
  instantiation with named ports and parameters. Only the project family's macros are offered, and
  a regenerated component's new ports appear without a reload.
- **HDL checking of macros**: the extension points slang-server and VHDL-LS at the family's macro
  declarations by writing `.slang/server.json` and, for VHDL projects, `vhdl_ls.toml` in the
  workspace folder (only its own entries are changed; turn off with `libero.hdl.writeServerConfigs`).
  A wrong port name on a macro is then an error, and hover and go-to-definition work on macros.
- **Libero Tcl**: in `.tcl` files, completion of Libero commands, their flags and fixed values
  (`run_tool -name {` offers the tool names), a hover with each command's flags, and problems for a
  misspelled flag or value, with a suggestion. The commands come from your install's help and its
  own command table, cached per Libero version (**Libero: Rebuild Tcl Command Table**). A first-line
  comment sets a file's dialect: `# libero-tcl: project`, `flashpro`, `smarttime`, `smartpower`,
  `smartdebug`, `derive` or `plain`; without one it is guessed from the commands the file uses.
  Every Tcl file also gets plain Tcl help: core commands, the file's own procs, and its variables.
- **PDC and SDC constraints**:
  - Completion: in PDC, `set_io -port_name` offers the root module's unassigned ports, `-pin_name`
    the free user I/O pins (hover shows each pin's function, bank, pair and clock roles), and
    `-io_std` the standards the pin's bank allows; `set_iobank` offers banks and voltages. In SDC,
    `get_ports`, `get_clocks`, and `get_cells`, `get_pins` and `get_nets` from the synthesized
    netlist, one hierarchy level at a time.
  - Problems, across the project's PDC files: a pin used twice, a pin the package lacks, outputs in
    one bank needing different bank voltages, a differential standard without its pair partner, a
    clock on a pin that is not a clock input, and a `-DIRECTION` value that is invalid or
    contradicts the design. In SDC, netlist names that do not exist (while the netlist is current).
- **Reports**: after a build, the _Reports_ view shows utilization, setup and hold timing (worst
  slack per clock, the worst paths, each expanded path), violations and warning counts. Clicking a
  path or pin opens the HDL line of its register. The status bar shows the worst slack and LUT use;
  **Libero: Show Build Summary** opens a page with the main figures. Reports from GUI and VS Code
  builds both work, and reports older than the synthesized netlist are flagged.

## Supported versions

| What             | Status                                                                                                                                          |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Libero SoC       | **2026.1** (2026.1.0.17) tested. Other versions may work but are untested.                                                                      |
| Operating system | **Linux** tested (Ubuntu 24.04). Windows is intended but not yet tested.                                                                        |
| Device families  | **PolarFire and PolarFire SoC** tested. SmartFusion2, IGLOO2 and RTG4 are untested; PDC help is read only for PolarFire.                        |
| Projects         | Saved by the same Libero release as your install. An older project is converted only after you confirm (with a backup); a newer one is refused. |
| VS Code          | 1.96 or later.                                                                                                                                  |

## Known limits

- **Libero must be closed on the project** while a job runs; the extension checks and refuses.
- **Configurators and SmartDesign stay in the Libero GUI.** Use **Open in Libero**; regenerated
  components are picked up when you come back.
- **Project scripts do not include components** configured in the GUI after the project was
  created; they live in the project folder. Export them to Tcl from Libero and `source` that from
  the script if the project must be rebuilt with them.
- **New projects can use only parts your license covers.** Libero refuses others with "Unable to
  select die".
- **Programming has been tested only without a board connected** (no programmer found).
- **Floorplan PDC commands** (`define_region`, `move_region`, ...) are completed but their
  coordinates are not checked against the die.
- **SDC `-hierarchical`, `-filter` and `-of_objects`** on `get_cells`, `get_pins` and `get_nets` are
  not modelled; the name patterns are still checked.
- **Netlist names** come from Synplify's synthesized netlist; flows where the names change after
  compile are not covered.
- **Timing paths link to source on a best-effort basis**: the register's declaration when its name
  can be matched, else the module's first line.
- **The device database and Tcl command table need Libero to run once** per Libero version and
  device or family (about a minute), and need a license for that run.
- Every Libero run needs a license; nothing works without one.

## Settings

| Setting                                   | Meaning                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `libero.installPath`                      | Libero install folder or `libero` executable. Empty: search `PATH`, then common install locations.      |
| `libero.licenseFile`                      | `LM_LICENSE_FILE` for Libero runs, e.g. `1702@licenseserver`. Empty: inherit VS Code's environment.     |
| `libero.export.formats`                   | Programming file formats (default STP, PPD).                                                            |
| `libero.export.trustedFacilityComponents` | Components in the exported programming file (default FABRIC, SNVM).                                     |
| `libero.newProject.folder`                | Folder for new projects (each in its own `<name>/`). Empty: New Project asks where.                     |
| `libero.deviceDatabase.autoBuild`         | Build the device database when the device has none yet (default on).                                    |
| `libero.program.programmer`               | FlashPro programmer id. Empty: the only connected programmer; stops if several are connected.           |
| `libero.hdl.writeServerConfigs`           | Write `.slang/server.json` and `vhdl_ls.toml` so the HDL servers know the family's macros (default on). |
