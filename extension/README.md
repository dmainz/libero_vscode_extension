# Libero for VS Code

Work on Microchip Libero SoC projects (PolarFire and PolarFire SoC) from VS Code. Libero runs headless
as the backend; the Libero project (its `.prjx` and folders) stays the source of truth.

## Status

Milestone M0 (foundations): opens a folder holding an existing Libero project and shows its device,
files, constraint associations and components in the **Libero Project** view. Read-only: nothing in the
project is changed.

## Settings

| Setting              | Meaning                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------ |
| `libero.installPath` | Libero install folder or `libero` executable. Empty: search `PATH`, then common locations. |

## Requirements

Libero SoC (Linux or Windows). Tested with 2026.1.
