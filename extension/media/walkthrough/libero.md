# Find Libero

The extension runs Libero SoC headless for builds, programming and the device database, and reads
the Microchip macro declarations from the install.

It looks on your `PATH` and in the usual install locations. If your install is elsewhere, set
`libero.installPath` to the install folder (the one holding `LiberoConfig.txt`). If your license
comes from a server, set `libero.licenseFile` (for example `1702@myhost`).

**Show Libero Install** reports which install was found.
