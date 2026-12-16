# M7 spike: build reports (Libero 2026.1)

Checked against Libero SoC 2026.1 (2026.1.0.17) on two builds of a scratch design for the owner's part
(PolarFire SoC MPFS250T FCG1152): two clocks, a 32-bit accumulator, a counter in a submodule, a
two-flop synchronizer, built to Verify Timing in batch once at 100 MHz (met) and once at 625 MHz
(failed), plus the owner's project0, built in the GUI. The fixtures in
`test/fixtures/2026.1/reports` are trimmed copies of those reports (a few paths, a few steps of one
expanded path), without the tool banner lines or local paths.

## Where the reports are

All in `designer/<root>/`, except Synplify's:

| Report                                                | Written by                  | Content                                                 |
| ----------------------------------------------------- | --------------------------- | ------------------------------------------------------- |
| `<root>_compile_netlist_resources.{xml,html,rpt}`     | Place and Route (compile)   | device, resource usage (Used / Total / Percentage)      |
| `<root>_max_timing_multi_corner.{xml,html}`           | Verify Timing               | setup: worst slack per clock, path sets, expanded paths |
| `<root>_min_timing_multi_corner.{xml,html}`           | Verify Timing               | hold, same layout, Hold column instead of Setup         |
| `<root>_{max,min}_timing_violations_multi_corner`     | Verify Timing               | flat list of failing paths ("No Path" when none)        |
| `<root>_{max,min}_timing[_violations]_<corner>`       | Verify Timing, when enabled | one corner (`slow_lv_ht`, `slow_lv_lt`, `fast_hv_lt`)   |
| `<root>_compile_netlist.log`, `<root>_layout_log.log` | Place and Route             | `Warning:` / `Error:` lines                             |
| `synthesis/<root>.srr`                                | Synplify                    | `@W` / `@E` lines with file and line                    |

- **Batch runs write XML; the GUI writes HTML.** The HTML is the XML run through
  `designer/<root>/rptstyle.xsl`: `<title>` → `h1`, each nesting level of `<section>` → `h2`..`h6`,
  `<text>` → `p`, `<header>`/`<row>`/`<cell>` → `th`/`td`. Both read into one model. When both
  exist, the newer is used.
- Which single-corner reports are written depends on Verify Timing's options
  (`configure_tool -name {VERIFYTIMING}`, help 21.6.25). A report that is switched off is left as a
  placeholder ("This report was not generated"); those are skipped.
- In XML, an "Expanded Path N" section is empty and its table follows it at the same level; in the
  HTML the table is inside the `h4`. The compile report's sections are also empty with the table
  following.
- SmartTime's `report -format csv` (help 21.8.49) would give CSV, but only from our own timing script;
  reading what Verify Timing already writes works for GUI builds too.

## Timing report content

- Summary table: Clock Domain, Required Period, Required Frequency, Worst Slack, Operating Conditions
  (the corner of the worst slack). An unconstrained clock (project0's PLL output) has `N/A`;
  unconstrained paths have slack `N/C`. Those are left undefined, not zero.
- Path sets per domain: "SET Register to Register", "SET External Setup", "SET Clock to Output",
  "SET External Recovery", "SET Register to Asynchronous", "SET Asynchronous to Register", and
  between clocks "SET clk_a to clk_b". Each lists paths (From, To, Delay, Slack, Arrival, Required,
  Setup or Hold, Minimum Period, Operating Conditions) and expands path 1.
- Pins are written `inst:PIN` here (`u_cnt/q[1]:CLK`), unlike the SDC check, which wants
  `inst/PIN` (M6). Register instances carry Synplify suffixes (`acc_Z[31]`), carry cells
  `mix_RNIN8JTL8[2]`.
- A failing Verify Timing still exits 0. The job log only says `Warning: Timing constraints have not
been met.`, so the slack must come from the report.

## Linking paths to source

The instance path is resolved through `synthesis/<root>.vm` (M6 reader) to the netlist module, which
maps back to the HDL module: by name, or for a Synplify parameter variant (`counter_8s`) by the
longest HDL module name that prefixes it. The leaf loses its bit index and then `_` suffixes one at a
time (`mix_RNIN8JTL8` → `mix`) until a declaration (`reg`, `wire`, `logic`, port; VHDL `signal`,
port) of that name is found in the module. Otherwise the module's first line is used. Every pin of
the scratch design's paths resolved to its declaration.

## Staleness

A report older than `synthesis/<root>.vm` is from an earlier netlist; a timing report older than
the compile report is from an earlier layout. project0's timing reports (9 Dec) are older than its
netlist (12 Dec) and are marked so.

## Warnings

Synplify's `@W` lines are counted in all files and in the project's own HDL files; in the scratch
design all 72 came from the component stubs in `component/syn_comps.v`, so the summary shows the
own-file count. Libero tool logs are counted by `Warning:` lines.
