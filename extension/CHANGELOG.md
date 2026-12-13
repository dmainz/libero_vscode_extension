# Changelog

## 0.0.1 (unreleased)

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
