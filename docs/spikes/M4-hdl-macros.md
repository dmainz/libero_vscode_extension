# M4 spike: macro declarations and generated components (Libero 2026.1)

Checked against the installed Libero SoC 2026.1 (2026.1.0.17) and the owner's project0 (PolarFire
SoC). No Microchip file is copied into the repo; tests use hand-written declarations in the same
style.

## Where the macros are declared

- Synplify's VHDL library map, `Libero_SoC/Synplify_Pro/lib/vhd/location.map`, names a file per
  family library: `PolarFire`, `smartfusion2`, `igloo2` and `rtg4`, each under `$LIB/generic/`.
- For PolarFire the file is `generic/acg5.vhd`. The Verilog declarations are the same name with
  `.v`. Synthesis of project0 (family PolarFireSoC) read `generic/acg5.v` (`top.srr`), so PolarFire
  SoC uses PolarFire's library.
- Both files declare the same 100 macros with the same port names and directions (checked by the
  opt-in integration test). The Verilog file uses Verilog-1995 declarations with
  `/* synthesis syn_black_box */` comments and body `parameter` lines. The VHDL file is a
  `COMPONENTS` package of `COMPONENT ... END COMPONENT` blocks, interleaved with
  `attribute ... of X: component is ...` lines that a naive parser mistakes for declarations.
- The family-to-library names for SmartFusion2, IGLOO2 and RTG4 come from the same map and are
  not yet checked against a project of those families.

## Generated components

- SmartDesign writes each component's top unit to `component/work/<name>/<name>.v` (or `.vhd`) next
  to its `.cxf`. The module is named after the component and uses the same Verilog-1995 style. The
  manifest's HDL source list also names it.
- Regenerating a core rewrites that file. The server re-reads a file when its modification time
  changes, and the extension's watcher on `component/**/*.{v,vhd}` also tells the server.

## Completion and stubs

- The language server offers each component, then each of the family's macros, where an
  instantiation can start: an identifier alone on a line, or `label : name` in VHDL. The inserted
  text is a full instantiation with named connections and tab stops. Components use
  `entity work.X` in VHDL; macros use the component from the family library.
- The extension writes ports-and-parameters stubs of the family's macros to its global storage
  (`hdl-stubs/v<format>/<Libero version>/<family>/`), once per version, family and stub format,
  for the HDL extensions to read. The VHDL stub is a `components` package of component
  declarations, because designs reach the macros through the `library polarfire` clause and
  `use polarfire.components.all`. A file of entities is not found that way.
- Without an HDL extension VS Code opens `.v` files as plain text. Completion still works because
  the server is registered by file extension as well as by language id, but there is no syntax
  highlighting.

## HDL extension spike: slang-server and VHDL-LS (2026-12-12)

Run headless in VS Code 1.150 on a copy of project0, with Hudson River Trading's slang-server
extension 0.3.3 (server 0.3.1, Linux x64 release binary) and VHDL-LS 0.7.0 (`hbohlin.vhdl-ls`,
embedded server). Both were installed into a scratch extensions folder. A small VHDL file that
instantiates CLKINT through `library polarfire` was added to the copy.

|                                        | No config                                                   | With the two config files                                                                                              |
| -------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `top.v`: `CFG2` macro (4 instances)    | "unknown module 'CFG2'" ×4                                  | resolved; hover shows ports and INIT; go-to-definition opens the stub                                                  |
| `top.v`: `PF_CCC_C0` component         | resolved (slang indexes every `.v` in the workspace)        | same                                                                                                                   |
| VHDL: `library polarfire` and `CLKINT` | "No such library 'polarfire'", "No declaration of 'CLKINT'" | resolved; hover shows the component                                                                                    |
| Wrong port on a macro                  | n/a                                                         | Verilog: "port 'BOGUS' does not exist in 'CFG2'" and "input port 'B' has no connection"; VHDL: "No declaration of 'Z'" |

Rerun with the Libero extension writing the config itself on a fresh copy: it wrote
`.slang/server.json`, skipped `vhdl_ls.toml` (project0 has no VHDL), and the CFG2 errors cleared.

The config files, both in the workspace root:

- `.slang/server.json`: `{ "index": [ { "dirs": ["<stub dir>"] } ] }`. An index entry outside the
  workspace adds to the default scan of the workspace's `.sv`, `.svh`, `.v` and `.vh` files and
  does not replace it.
- `vhdl_ls.toml`: `[libraries]` with `polarfire.files = ["<stub dir>/polarfire.vhd"]`. VHDL-LS also
  reads `~/.vhdl_ls.toml` and `VHDL_LS_CONFIG`, but those apply to every project, and the stub
  path depends on the Libero version and family.

Other findings:

- slang-server's extension contributes language ids `verilog`, `systemverilog`, `sdc`, `tcl`,
  `xdc` and `dotf`, with grammars. `.v` files open as `verilog` and are highlighted.
- It offers its own module-instance completions. Once resolved, a macro's entry is a full
  instantiation built from the stub, the same as ours, so the Libero server leaves Verilog macros
  out when slang indexes the stubs. For a generated component, slang inserts
  `PF_CCC_C0 pF_CCC_C0 ();` without ports (SmartDesign declares them in the module body), so
  components are still offered by both. Ours lists every port.
- slang's extension waits for an answer to its download prompt before its activation finishes, so
  any extension that depends on it waits too. Extension tests set `slang.path` to a release binary
  fetched once into `.vscode-test`.
- On first start, slang-server's extension asks to download its server from the project's GitHub
  releases, unless `slang.path` points at a binary.
- The two warnings left in `top.v` (no time scale, a port connected to nothing) are slang lints on
  the design itself, not on the macros.
