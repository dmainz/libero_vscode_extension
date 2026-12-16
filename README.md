# Libero VS Code extension (monorepo)

A VS Code extension for Microchip Libero SoC projects. Libero runs headless as the backend; the Libero
project is the source of truth and is changed only through generated Libero Tcl jobs.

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

M0 (foundations) and M1 (edit and build an existing project) are implemented. M2 (programming) is
implemented but only tested without a board. M3 (device service) and M4 (HDL completion) are implemented; M5 (Libero-aware Tcl) is implemented; M6 (constraints) is in progress. Spike notes:
[M0](docs/spikes/M0-project-settings.md) (reading projects), [M1](docs/spikes/M1-batch-jobs.md) (batch jobs,
open sessions, killed jobs, file management), [M2](docs/spikes/M2-programming.md) (FlashPro Express), [M3](docs/spikes/M3-device-data.md) (device data), [M4](docs/spikes/M4-hdl-macros.md) (macros and components), [M5](docs/spikes/M5-libero-tcl.md) (Tcl commands), [M6](docs/spikes/M6-constraints.md) (constraints).
