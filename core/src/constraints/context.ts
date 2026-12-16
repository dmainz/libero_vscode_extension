import type { DeviceDatabase } from "../device/database";
import type { IoStdKinds } from "./pdc";

/**
 * What the language server needs for PDC and SDC editing (plan M6), sent by the extension when
 * the project, its device database or its constraint files change.
 */
export interface ConstraintContext {
  projectDir?: string;
  /** The project's I/O and floorplan PDC files (absolute paths), checked together. */
  pdcFiles: string[];
  /** The project's SDC files; their create_clock ports are the design's clocks. */
  sdcFiles: string[];
  device?: DeviceDatabase;
  ioStdKinds?: IoStdKinds;
  /** The root module and the HDL files that may define it (top-level ports). */
  top?: { name: string; files: string[] };
  /**
   * The synthesized netlist (`synthesis/<root>.vm`) for SDC get_cells, get_pins and get_nets,
   * with the HDL files it is dated against.
   */
  netlist?: { file: string; hdlFiles: string[] };
  /** SDC files used only by synthesis: their names are RTL names, so the netlist does not apply. */
  synthesisOnlySdc?: string[];
}

/** Client → server notification carrying the ConstraintContext. */
export const CONSTRAINT_CONTEXT_NOTIFICATION = "libero/constraintContext";
