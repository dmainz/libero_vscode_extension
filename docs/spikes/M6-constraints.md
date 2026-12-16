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
| `-DIRECTION` value or mismatch | Values Libero writes; the root module's port directions             |

The VCCI rule covers only ports that drive their pin (outputs and inouts, from the root module's
port direction, else `-DIRECTION`; unknown means not checked; see `-DIRECTION` below). Inputs are left out. Microchip's
knowledge base says PolarFire and PolarFire SoC GPIO banks take mixed-voltage I/O: differential
receivers (MIPI25, and so LVDS25) work in a 3.3 V bank beside LVCMOS33 because their input specs do
not depend on the bank voltage (input common mode below VDDI - 0.4 V), and a 2.5 V bank also accepts
LVCMOS33/18/15/12 inputs ("Using VDDI=3.3V with MIPI RX on PolarFire GPIO Banks"; "I/O Bank Setting
does not reflect available I/O standards correctly for mixed voltage I/Os"). The help's `-vcci` table
lists the standards that match a bank voltage, not which inputs it accepts; the User I/O User Guide's
per-voltage input table was not found, so inputs are not checked. `-io_std` completion likewise
filters by bank voltage only for outputs and inouts.

## `-DIRECTION`

Tried on scratch designs synthesized for the owner's part:

- **What Libero writes.** Its generated PDC (`designer/<root>/<root>.nmatinit.pdc`) writes
  `INPUT`, `OUTPUT` or `INOUT`, from the synthesized I/O buffer: an HDL inout that is both read
  and driven is `INOUT`, one that is only driven is `OUTPUT`. project0's older `top.pdc` writes
  `Input` and `Output`.
- **What Libero reads.** Nothing checks the value: `check_pdc_constraints -tool {designer}` and
  Place and Route both passed, with no message, for `OUTPT`, `BIDIR`, lower case, `OUTPUT` on an
  input port, `INPUT` on an output and `INOUT` on an input. Directions come from the netlist.

So the extension takes a port's direction from the root module, and uses `-DIRECTION` only to
narrow an HDL inout or when the module is unknown. It warns (Libero does not) about a value other
than the three, with a "did you mean", and about a value the port cannot have: an HDL input must
be `INPUT` and an output `OUTPUT`, while an inout may be any of the three. Completion after
`-DIRECTION` offers the three, the port's own first.

## SDC netlist objects

`get_cells`, `get_pins` and `get_nets` in timing SDC files name objects of the synthesized netlist,
`<project>/synthesis/<root>.vm`. Synthesis writes it as structural Verilog, one module per design
module (hierarchy kept), with port and wire declarations and instances of primitives (`SLE`,
`CFG2`, `ARI1`, `CLKINT`, `INBUF` ...) connected by pin name. Names are the netlist's, not the
RTL's: bus-bit instances are escaped identifiers (`\din_r[0] `), nets get suffixes (`s1_Z`,
`en_async_c`, `clk_cZ`) and parameterized modules are renamed (`counter` → `counter_8s`). Beside it,
`project_rtls.txt` lists the HDL files synthesis read (one quoted path per line).

Libero's own check (`check_sdc_constraints -tool {timing}`) on a scratch design synthesized for the
owner's part settled how names are written. It rejected:

- the `inst:PIN` form the help's `get_pins` example shows (`u_sync/s1:D`); `u_sync/s1/D` passes;
- a module instance as a cell (`get_cells {u_cnt}`) or for its pins (`u_cnt/clk`): the timing view
  is flat, so only primitives are cells and have pins;
- a bus net by its base name (`count_c`); `count_c[3]` passes.

It accepted hierarchical nets (`u_cnt/count_c[1]`) and `*` matching across levels (`*s1`,
`*/s1/D`). The extension's names follow this, and on the 23 patterns tried it flags the same ones
Libero does.

The netlist counts as stale when an HDL file synthesis read, or one of the project's HDL files, is
newer than it. Then nothing is checked (names change with every synthesis) and completions say so.
SDC files associated only with synthesis are skipped: their names are RTL names.

## Checked on real files

- project0's `top.pdc`, `user.pdc` (owner's pin assignments) and `user.sdc`: no problems from the
  flag checks or the device rules.
- project0's netlist was reported stale (its `top.v` is newer than the last synthesis), as expected.
- A scratch PDC with one planted error per rule, against the real database: each reported once,
  with the expected message (before the voltage rule was narrowed to outputs).

## Not covered

- SDC `get_pins`, `get_nets` and `get_cells` with `-hierarchical`, `-filter` or `-of_objects`: the
  patterns are still checked, but those options' meaning is not modelled.
- Names after compile, for families or flows where they differ from the synthesized netlist.
- Floorplan coordinate ranges: needs the fabric extents, which no batch report gives (M3 spike).
