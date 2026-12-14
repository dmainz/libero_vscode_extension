# M5 spike: where Libero's Tcl commands are described (Libero 2026.1)

Checked against the installed Libero SoC 2026.1 (2026.1.0.17) and a scratch copy of the owner's
project0 (PolarFire SoC). Nothing from the install is copied into the repo; tests use hand-written
pages and lines in the same shapes.

## Two sources in the install

### The installed help

- `Libero_SoC/Designer/doc/libero_help/` holds the Libero help as about 4,400 HTML pages. The Tcl
  Command Reference is chapter 21. Each command has its own page, titled `21.<section>.<n> <name>`
  (SmartDebug's are one level deeper).
- A command page has a syntax block (`<pre>`) and an Arguments table with Parameter, Type and
  Description columns. Enumerated values are a bullet list in the Description cell. Some items are a
  value alone (`SYNTHESIZE`); others are a value followed by prose (`TRUE - creates a backup ...`),
  so only the leading token is a value.
- 420 commands on 432 pages in sections 21.3 to 21.17. Twelve names appear in two sections with
  different flags: `open_project` takes `-file` in the project dialect and `-project` in FlashPro
  Express, and `read_sdc` differs between SmartTime and Derive Constraints. Completion therefore
  has to know the file's dialect.
- Section 21.6, "Command Tools", has one page per tool name accepted by `run_tool -name` and
  `configure_tool -name` (25 names). The `run_tool` page itself lists only 12.
- 24 pages have no Arguments table (commands without arguments, or overview pages).

| Section | Tool (dialect)                | Commands | Runs in the project interpreter |
| ------- | ----------------------------- | -------- | ------------------------------- |
| 21.3    | Project Manager (project)     | 101      | 100                             |
| 21.4    | SmartDesign (project)         | 55       | 55, after a project is open     |
| 21.5    | HDL (project)                 | 9        | 9                               |
| 21.7    | MSS (project)                 | 5        | 5                               |
| 21.10   | Programming and Configuration | 24       | 11; the rest are SPM scripts    |
| 21.11   | FlashPro Express              | 29       | 7 (the shared project commands) |
| 21.12   | Configure JTAG Chain          | 17       | 0                               |
| 21.8    | SmartTime                     | 68       | 0                               |
| 21.9    | SmartPower                    | 58       | 0                               |
| 21.13   | SmartDebug                    | nested   | 0                               |
| 21.14   | System Builder (project)      | 15       | 15                              |
| 21.15   | SSN Analyzer                  | 6        | 0                               |
| 21.16   | HSM                           | 6        | 0                               |
| 21.17   | Derive Constraints            | 11       | 1                               |

### Libero's own command table

- The batch interpreter (`libero SCRIPT:<file>`) defines 339 commands with no project open and
  516 with one open: SmartDesign and other commands register only when a project is open.
- `dump_tcl_support -file <path>` (undocumented, listed by `info commands`) writes every project
  command's signature, one per line (some continued with `\`):
  `run_tool -name "tool name" [-script "script to execute"] [-defvar "user def variables"]* ...`.
  The file starts with a key to its notation: `-p "x"` required, `[-p "x"]` optional, `[-p "x"]*`
  repeatable, `[-p "x"]+` at least one, `"[x]+"` a list value. Enumerated values are written
  `"TRUE | FALSE"` or `"synthesis | designer | ..."`.
- 527 lines for 499 commands. It covers all of the project dialect (98 of the 101 Project
  Manager commands are listed, plus about 130 commands the help does not describe), and none of the
  other tools' dialects. It does not list `run_tool`'s tool names (`"tool name"`).
- On a throwaway project made with `new_project` it takes 4.7 s. The output depends on the
  family: PolarFire and PolarFire SoC differ in a few commands and flags (for example
  `-bank_report`, `export_ba_files`).
- A wrong flag fails with `Parameter 'bogus' is not defined. Valid command formatting is ...`; a
  wrong tool name with `Invalid tool name NOPE`.

## Decision for the implementation

- Build the schema at run time from the user's install and cache it per Libero version and family,
  like the device database: the dump on a throwaway project (seconds) for the project dialect's
  flags, required and repeatable flags and enumerated values; the help pages (file reads) for the
  other dialects, for `run_tool`/`configure_tool` tool names, and for enumerated values the dump
  leaves as a placeholder. Without a license the help alone still gives every dialect.
- Keep only names, flags, required/repeat markers and enumerated values. No descriptions or
  placeholder text are stored, and nothing generated is committed: the dump is family-specific and
  the help is Microchip's text.
- Dialects: project (21.3, .4, .5, .7, .14 and the dump), FlashPro Express (21.11), SmartTime
  (21.8), SmartPower (21.9), SmartDebug (21.13), Derive Constraints (21.17). JTAG chain, SSN
  Analyzer, HSM and SPM scripts are left for later.

## Checked on real scripts

- Libero's own scripts in a project (`designer/<root>/run_*.tcl`, `synthesis/*.tcl`,
  `constraint/run_*.tcl`) are written for internal interpreters (`set_def`, `read_adl`, `map_netlist`,
  `DESIGN=top` lines) that neither source describes. Checked as project Tcl they gave dozens of false
  reports, so the language server leaves files in Libero's generated folders, and any `run_*.tcl`
  in the project, unchecked unless they carry a `# libero-tcl:` pragma.
- `export_script` (Libero's own export of a project script) writes `-do_backup_on_convert 1`, where
  the dump lists `"TRUE | FALSE"`: a flag whose values are TRUE and FALSE accepts any Tcl boolean.
- `dump_tcl_support -file x.txt` also writes `x_syntax_error.txt`, an identical copy. Both land in
  the job's temporary folder.
- The extension's own generated jobs and a hand-written build script (procs, `foreach`, `if
{[catch {...}]}`) gave no reports; the same script with four typos (a flag, a tool name, two more
  flags) gave exactly those four, each with a "did you mean".
- Commands in `proc`, loop and `if` bodies and in `[...]` inside `if`/`while`/`for` conditions are
  checked. Other braced words are data to Tcl until run time, so they are not.
