import { promises as fs } from "node:fs";
import type { HdlLanguage, HdlModule } from "./model";
import { parseHdl } from "./library";

/** What the index serves: the family's macro library files and the project's component files. */
export interface HdlContext {
  family: string;
  /** VHDL library holding the macros (for the `library` clause). */
  macroLibrary?: string;
  macroFiles: { verilog?: string; vhdl?: string };
  /** Component name → HDL files that may declare it. */
  components: { name: string; files: string[] }[];
  /**
   * Languages whose macros another language server already completes (slang-server, once its
   * config indexes the stubs). Macros are left out there to avoid duplicate entries; components
   * are still offered, since slang's instance completion omits ports declared in a module body.
   */
  macrosCompletedElsewhere?: HdlLanguage[];
}

export interface IndexedUnit {
  module: HdlModule;
  kind: "macro" | "component";
}

/** Parsed HDL declarations, cached per file and re-read when the file's mtime changes. */
export class HdlIndex {
  private files = new Map<string, { mtimeMs: number; modules: HdlModule[] }>();
  private context: HdlContext = { family: "", macroFiles: {}, components: [] };

  setContext(context: HdlContext): void {
    this.context = context;
  }

  get family(): string {
    return this.context.family;
  }

  get macroLibrary(): string | undefined {
    return this.context.macroLibrary;
  }

  /** Forgets a file's cached parse (e.g. after a watcher event). */
  invalidate(file?: string): void {
    if (file) {
      this.files.delete(file);
    } else {
      this.files.clear();
    }
  }

  private async read(file: string): Promise<HdlModule[]> {
    let mtimeMs: number;
    try {
      mtimeMs = (await fs.stat(file)).mtimeMs;
    } catch {
      this.files.delete(file);
      return [];
    }
    const hit = this.files.get(file);
    if (hit && hit.mtimeMs === mtimeMs) {
      return hit.modules;
    }
    const modules = parseHdl(await fs.readFile(file, "utf8"), file);
    this.files.set(file, { mtimeMs, modules });
    return modules;
  }

  /** The module or entity called `name` in `files` (case-insensitive), e.g. the root module. */
  async moduleNamed(name: string, files: readonly string[]): Promise<HdlModule | undefined> {
    for (const f of files) {
      const m = (await this.read(f)).find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (m) {
        return m;
      }
    }
    return undefined;
  }

  /** The family's macros as declared for `language` (falls back to the other language's file). */
  async macros(language: HdlLanguage): Promise<HdlModule[]> {
    const { verilog, vhdl } = this.context.macroFiles;
    const file = language === "verilog" ? (verilog ?? vhdl) : (vhdl ?? verilog);
    return file ? this.read(file) : [];
  }

  /** Each component's top unit (the module or entity named after it). */
  async components(): Promise<HdlModule[]> {
    const out: HdlModule[] = [];
    for (const c of this.context.components) {
      for (const f of c.files) {
        const top = (await this.read(f)).find((m) => m.name.toLowerCase() === c.name.toLowerCase());
        if (top) {
          out.push(top);
          break;
        }
      }
    }
    return out;
  }

  /** Components first (they shadow a macro of the same name), then macros. */
  async units(language: HdlLanguage): Promise<IndexedUnit[]> {
    const comps = await this.components();
    const names = new Set(comps.map((c) => c.name.toLowerCase()));
    const elsewhere = this.context.macrosCompletedElsewhere?.includes(language) ?? false;
    const macros = elsewhere
      ? []
      : (await this.macros(language)).filter((m) => !names.has(m.name.toLowerCase()));
    return [
      ...comps.map((module) => ({ module, kind: "component" as const })),
      ...macros.map((module) => ({ module, kind: "macro" as const })),
    ];
  }
}

/** Client → server notification carrying the HdlContext (project device and component files). */
export const HDL_CONTEXT_NOTIFICATION = "libero/hdlContext";
/** Client → server notification that an HDL file changed on disk: `{ file?: string }`. */
export const HDL_CHANGED_NOTIFICATION = "libero/hdlChanged";
