# Changelog

## 0.0.1 (unreleased)

- M9 (in progress): new projects. **New Project** picks a device from the install's part tables
  (family, die, package, speed, range with license tier, core voltage), the workspace files to link
  or import, the HDL language and root module, writes `create_<name>.tcl` and runs it.
  **Recreate Project from Script** rebuilds the project from that script; **Change Device** runs
  `set_device` on the open project.

- M9 fixes: the device list is found below the install root's `Libero_SoC/` folder; temperature
  ranges are named (Industrial, Military, …) with the license tier the parts need; the Libero
  Project view's header names the active project; **Open in Libero** starts the GUI through the
  systemd user manager on Linux, so the desktop gives it its own dock icon instead of VS Code's.
  New extension icon (PNG) and sidebar icon (SVG).

- M8 (in progress): README rewritten for users: setup steps, supported Libero versions, platforms and
  families, known limits, and every setting. Not published.

- M7 (in progress): build reports. Reads the compile resource report and Verify Timing's setup,
  hold and violations reports from designer/<root>/ (XML from batch builds, HTML from the GUI) and
  Synplify and Place and Route warning counts. A Reports view (utilization, worst slack per clock,
  path sets, expanded paths, messages), a status bar item with the worst slack and LUT use, and a
  Build Summary page. Timing pins open the declaring HDL line through the synthesized netlist.
  Reports older than the netlist are marked.

- M6 (in progress): PDC and SDC. `pdc` and `sdc` languages (Tcl grammar). PDC commands read at
  run time from the help's PolarFire PDC chapter (shared pages split by heading; flags from its
  examples, such as -DIRECTION); SDC uses SmartTime's commands. Completion of ports, free pins,
  I/O standards by bank type, pin polarity and (for outputs) bank voltage, banks and voltages, get_ports and get_clocks;
  pin hover. Problems across the project's PDC files: duplicate pin, pin not in package, VCCI
  conflict between outputs in a bank, differential standard without its pair partner, clock on a non-clock pin.
  The language server now publishes the device fit problems M3 published from the extension.
  SDC get_cells, get_pins and get_nets from the synthesized netlist (synthesis/<root>.vm): completion
  by hierarchy level, and a warning for names it lacks, written as Libero's SDC check expects
  (inst/PIN, primitives only, nets by bit). Not checked while the netlist is older than the HDL;
  synthesis-only SDC files are skipped.
  -DIRECTION: completion of INPUT, OUTPUT and INOUT, and warnings for other values and for values
  that contradict the root module. Port directions now come from the root module first, since
  Libero ignores -DIRECTION when reading (checked with Place and Route).

- M5 (in progress): Libero Tcl. Command table built at run time from the installed help (every
  dialect) and Libero's `dump_tcl_support` on a throwaway project (project dialect), cached per
  Libero version and family; Rebuild Tcl Command Table. Tcl language and grammar; completion of
  commands, flags and fixed values; hover signatures; problems for unknown flags, values outside a
  fixed set, missing required flags, and (with a `# libero-tcl:` pragma) unknown commands. Dialect
  from the pragma or the commands used; Libero's generated scripts are skipped. Works in unsaved
  files. Plain Tcl help in every Tcl file: core commands with signatures, subcommands, the file's
  procs, and variables after `$`.

- M4 (in progress): Libero language server with instantiation completion for the device family's
  macros (from the Synplify library in the Libero install) and the project's generated components,
  Verilog/SystemVerilog and VHDL; components re-read when regenerated; macro stub files. Depends on
  slang-server and VHDL-LS and writes their config files so macro instances are checked and
  navigable (`libero.hdl.writeServerConfigs`). Requires VS Code 1.96.2 or later.
  Get Started walkthrough (opened on install, and by Libero: Get Started) says that slang and
  VHDL-LS come with the extension and that slang asks to download slang-server. It has a Download
  slang-server button, ticked once the server runs. The slang-server reminder links to it. The package
  now includes the language server bundle.

- M3: device database from Libero's pin and bank reports (throwaway project) and the installed help's
  I/O standard tables, cached per Libero version and device; device-change check of I/O constraints, re-run when a PDC is saved;
  Rebuild Device Database.

- M2: Program Device (PROGRAM, VERIFY, ERASE) with FlashPro Express on an exported programming job;
  Export Programming Job; clear error when no programmer is connected. Not yet tested with a board.

- M1: headless build steps as commands and tasks, job log, cancel, Problems-panel diagnostics from Libero
  and Synplify, status bar; add/remove/rename files, set root, constraint association through generated Tcl
  jobs; open-session and version checks before each job; Open in Libero.

- M0: project detection, project model read from `.prjx`, Libero install discovery and version check,
  read-only Libero Project view.
