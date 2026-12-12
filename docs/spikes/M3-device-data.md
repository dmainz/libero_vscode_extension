# M3 spike: device data

Libero SoC 2026.1 (2026.1.0.17), Linux, owner's project0 device (PolarFire SoC `PA5SOC250T`, `fcg1152`),
run on copies and throwaway projects. Seen 2026-12-12.

## Pin and bank reports (`export_pin_reports`)

- `export_pin_reports` with `-export_dir <dir>` and all four report flags set to 1 writes, among others, `<root>_pinrpt_boardlayout.csv` (every package pin: 1,152 rows for
  FCG1152) and `<root>_bankrpt.rpt`.
- The board-layout CSV has a 3-line "Device Selection" header (release, version, family, die, package),
  a "Pin Report" line, the column names, one row per pin, then a blank line and a legend. Columns used:
  Pin, Port, Function, Bank, State, I/O Std, Direction.
- Function names encode the I/O type, pair index, polarity and bank, plus roles after `/`:
  `GPIO173PB1/CLKIN_S_3/CCC_SW_CLKIN_S_3`, `HSIO87PB0/DQS`, `MSSIO19B2`. Power and other pins: `VSS`,
  `VDDI1`, `NC`, `XCVR_0_RX0_P`, ...
- The bank report's "I/O Bank Resource Usage" table gives each bank's type (HSIO, GPIO, MSS_IO, JTAG,
  MSS_SGMII_IO, MSS_DDR_IO), single-I/O and differential-pair totals, and the design's bank voltage.
- The reports name the die `MPFS250T`, while the `.prjx` says `PA5SOC250T` (same as FlashPro Express, M2).

## Throwaway project

- An empty `new_project` cannot export pin reports (the command fails).
- A one-gate design (`assign b = a`) after `run_tool -name SYNTHESIZE` can: about 60 s in total
  (new project, import, synthesis, export).
- Pin, Function and Bank columns were identical for the owner's project0 and the throwaway project, so
  the device data does not depend on the design. **Decision:** always harvest from a throwaway project
  in a temporary folder. The plan's first choice was the user's project; the throwaway never touches it,
  needs no open-session check, and runs while the Libero GUI has the project open.
- `new_project` took the `.prjx` values as they are (family `PolarFireSoC`, die `PA5SOC250T`, package
  `fcg1152`, speed `-1`, die voltage `1.05`, part range `EXT`).

## I/O standards

- Not in any batch report. The PDC help page for `set_iobank` ("PDC Commands for PolarFire", 10.1.3.1 in
  2026.1) has tables "set_iobank Standards" (bank type → standards), "-vcci Values" (bank voltage →
  standards) and "-vref Values".
- The extension reads that page from the user's install at run time (found by title and table captions,
  not section number) and stores the result only in the cached database: copied documentation text is
  not committed (plan rule). Finding and parsing the page took 0.04 s.
- The `set_io` page's per-bank-type lists differ slightly from `set_iobank`'s (e.g. SLVS25 for GPIO is
  only in the latter). The extension uses `set_iobank`'s tables.
- Install data (`Designer/data/aPA5SOC/...`) is mostly binary (`.ddf`). The IBIS model files list
  standards per bank type too, but carry no bank-voltage table; not used.

## Not found

- **Fabric extents for regions**: no batch report or text install file gives the fabric grid size.
  Open; needed for region constraints (M6).

## Device change

- With a database for `fcvg484` (same die), the pins Libero had placed on FCG1152 (B11, C9, C11, D9,
  M14) were checked: B11 is VSS and M14 is VDD on FCVG484, so both are reported; the others are user
  I/O there too.
- A package change in the GUI takes effect in Libero at once (its own working files and the next
  build use the new package), but the `.prjx` keeps the old package until the project is saved.
  The extension follows the `.prjx`, so it shows the new device only after **Project → Save
  Project**; it then reloads on its own (owner check, 2026-12-12).

## Fixtures

`test/fixtures/2026.1/device/`: an 11-pin excerpt of the board-layout CSV (long note column and legend
removed) and the bank table of the bank report, from the throwaway project. No full device data is
committed.
