# Libero VS Code extension (monorepo)

A VS Code extension for Microchip Libero SoC projects. Libero runs headless as the backend; the Libero
project is the source of truth and is changed only through generated Libero Tcl jobs.

> **Not sanctioned by Microchip.** This is an independent project. It is not made, endorsed or
> supported by Microchip Technology Inc. Libero, PolarFire, SmartFusion, IGLOO, RTG4 and FlashPro are
> Microchip's names for their products. No Microchip files or documentation are included in this
> repository; the extension reads them from your own licensed Libero install at run time.

| Package                           | What it is                                                                                                |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `core/`                           | Editor-free logic: project model, install discovery, jobs, device data, HDL parsing. No `vscode` imports. |
| `server/`                         | Language server: HDL instantiation completion (M4), Libero Tcl (M5), PDC and SDC (M6).                    |
| `extension/`                      | VS Code client: Libero Project view, commands, tasks, language client, slang/VHDL-LS config.              |
| `test/fixtures/<libero-version>/` | Projects and logs from a licensed install, used by unit tests.                                            |

## Develop

```sh
npm install
npm run build          # core → server → extension bundle
npm test               # Vitest: core and server (Libero integration tests skip)
npm run test:integration -w core   # real Libero jobs on a temp copy; needs LIBERO_SAMPLE_PROJECT=<project folder>
npm run test:extension # @vscode/test-cli: real VS Code, opens test/fixtures/2026.1/project0
npm run lint && npm run format:check
npm run package && npm run vsix -w extension
```

In VS Code, **Run Extension on project0 fixture** (F5) opens a development host on the fixture project.

## Status

M0 to M7 and M9 are implemented: project view and builds, programming (tested only without a
board), device database, HDL completion, Libero Tcl, PDC and SDC constraints, build reports, and new
projects from a script kept in the repository (New Project, Recreate Project from Script, Change
Device). M8 (release) is in progress: the user-facing README is done, and the extension is not
published. Still open: checks in the Libero GUI for M4, M6, M7 and M9, programming a real board
(M2), device-dependent Tcl values, and floorplan coordinate ranges (Libero gives no batch report of
the fabric size). The user-facing README, with setup, supported versions and known limits, is
[extension/README.md](extension/README.md).

Spike notes: [M0](docs/spikes/M0-project-settings.md) (reading projects), [M1](docs/spikes/M1-batch-jobs.md)
(batch jobs, open sessions, killed jobs, file management), [M2](docs/spikes/M2-programming.md) (FlashPro
Express), [M3](docs/spikes/M3-device-data.md) (device data), [M4](docs/spikes/M4-hdl-macros.md) (macros and
components), [M5](docs/spikes/M5-libero-tcl.md) (Tcl commands), [M6](docs/spikes/M6-constraints.md)
(constraints), [M7](docs/spikes/M7-reports.md) (reports), [M9](docs/spikes/M9-new-projects.md) (new
projects).
