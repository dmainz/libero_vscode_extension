# Changelog

## 0.0.1 (unreleased)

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
