# M6 spike: PDC and SDC commands and device rules (Libero 2026.1)

Checked against the installed Libero SoC 2026.1 (2026.1.0.17), the owner's project0 (PolarFire
SoC, MPFS250T FCG1152) and its cached device database. Nothing from the install is copied into the
repo; tests use a made-up device and hand-written pages in the same shapes.

## Where the commands are described

- **PDC** is chapter 10 of the installed help: 10.1 "PDC Commands for PolarFire" (PolarFire and
  PolarFire SoC) and 10.2 "PDC Commands for SmartFusion2 and IGLOO2". Only 10.1 is read; the
  SmartFusion2/IGLOO2 family mapping is not verified.
- The section pages are titled "10.1 Introduction", so the section name comes from the page's
  navigation link (`<ph>10.1</ph> PDC Commands for PolarFire`), which every page in the section
  carries.
- I/O commands (`set_iobank`, `reserve`, `set_io`, `set_location`) have a page each. Floorplanning
  (`assign_region`, `assign_net_macros`, `define_region`, `move_region`), netlist attributes
  (`set_ioff`, `set_preserve`) and post-layout edits (`edit_io`, `edit_instance_delay`) share a page
  per group, one heading per command (`10.1.5.1 assign_region`). 12 commands in all.
- The `set_io` syntax block leaves out `-DIRECTION`, which Libero writes into its own PDC files
  (project0's `top.pdc` and `user.pdc`). The section's "PDC Syntax Conventions" examples use it, so
  flags in the section's examples are added as optional flags. PDC flags are matched in any case:
  the help writes both `-io_std` and `-IN_DELAY`.
- Value lists written in a syntax line (`-type <inclusive|exclusive|empty>`, `-fixed <true|false>`)
  are read as the flag's values.
- Libero's `dump_tcl_support` (M5) has no PDC commands: they are not in the project interpreter.
  PDC flag problems are therefore warnings, as for the other help-only dialects.
- **SDC** commands (`create_clock`, `set_input_delay`, `get_ports` ...) are in the SmartTime Tcl
  section (21.8). `.sdc` files use that dialect.

## Device rules

The `set_io` page has a table of every `-io_std` value with Single and Differential columns (73
values). Two standards the bank tables list are missing from it (`HSTL12I`, `LVDS33`): completion
offers them on any pin, and the differential rules do not apply to them.

| Rule                           | Data                                                                |
| ------------------------------ | ------------------------------------------------------------------- |
| Duplicate pin                  | All PDC files checked together (place-and-route associations)       |
| Pin not in package             | Device database pins (M3); also supply pins and unknown banks       |
| VCCI conflict within a bank    | Help's `-vcci` table (M3): outputs and inouts in a bank at one VCCI |
| Differential without partner   | Pairs and P/N side (M3) and the Single/Differential table           |
| Clock on non-clock-capable pin | `create_clock [get_ports ...]` in the SDC files; pin CLKIN roles    |

The VCCI rule covers only ports that drive their pin (outputs and inouts, from `-DIRECTION` or
else the root module's port direction; unknown means not checked). Inputs are left out. Microchip's
knowledge base says PolarFire and PolarFire SoC GPIO banks take mixed-voltage I/O: differential
receivers (MIPI25, and so LVDS25) work in a 3.3 V bank beside LVCMOS33 because their input specs do
not depend on the bank voltage (input common mode below VDDI - 0.4 V), and a 2.5 V bank also accepts
LVCMOS33/18/15/12 inputs ("Using VDDI=3.3V with MIPI RX on PolarFire GPIO Banks"; "I/O Bank Setting
does not reflect available I/O standards correctly for mixed voltage I/Os"). The help's `-vcci` table
lists the standards that match a bank voltage, not which inputs it accepts; the User I/O User Guide's
per-voltage input table was not found, so inputs are not checked. `-io_std` completion likewise
filters by bank voltage only for outputs and inouts.

## Checked on real files

- project0's `top.pdc`, `user.pdc` (owner's pin assignments) and `user.sdc`: no problems from the
  flag checks or the device rules.
- A scratch PDC with one planted error per rule, against the real database: each reported once,
  with the expected message (before the voltage rule was narrowed to outputs).

## Not covered

- SDC `get_pins`, `get_nets` and `get_cells` from the synthesized netlist (plan task left open).
- Floorplan coordinate ranges: needs the fabric extents, which no batch report gives (M3 spike).
