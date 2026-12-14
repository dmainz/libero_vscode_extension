import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  buildTclSchema,
  dumpLayout,
  generateDumpScript,
  helpDirOf,
  readDump,
  readHelpCommands,
  TCL_SCHEMA_NOTIFICATION,
  TclSchemaCache,
  type HelpCommands,
  type TclSchema,
  type TclSchemaParams,
} from "@libero/core";
import type { HdlClient } from "./hdlClient";
import type { JobRunner } from "./jobRunner";
import type { ProjectService } from "./projectService";

export type TclSchemaStatus =
  | { kind: "none" }
  | { kind: "ready"; schema: TclSchema; fromCache: boolean }
  | { kind: "building"; schema?: TclSchema };

/**
 * The Tcl command table for the active project's Libero version and family
 * (docs/spikes/M5-libero-tcl.md). The installed help gives every dialect at once (file reads);
 * Libero's own `dump_tcl_support`, run on a throwaway project (seconds), then makes the project
 * dialect exact. The result is cached per Libero version and family, and sent to the language
 * server.
 */
export class TclSchemaService implements vscode.Disposable {
  private readonly cache: TclSchemaCache;
  private readonly subs: vscode.Disposable[] = [];
  private _status: TclSchemaStatus = { kind: "none" };
  private readonly changed = new vscode.EventEmitter<TclSchemaStatus>();
  readonly onDidChange = this.changed.event;
  private updating: Promise<void> = Promise.resolve();
  /** The dump could not run because another job was running; try again when it ends. */
  private dumpPending = false;

  constructor(
    context: vscode.ExtensionContext,
    private readonly service: ProjectService,
    private readonly jobs: JobRunner,
    private readonly client: HdlClient,
    private readonly log: vscode.LogOutputChannel,
    /** Run the dump job automatically (off in extension tests, which start it themselves). */
    private readonly autoDump: boolean,
  ) {
    this.cache = new TclSchemaCache(path.join(context.globalStorageUri.fsPath, "tcl"));
    this.subs.push(
      this.changed,
      service.onDidChange(() => void this.update()),
      jobs.onDidChangeRunning((running) => {
        if (!running && this.dumpPending) {
          this.dumpPending = false;
          void this.rebuild(false);
        }
      }),
    );
  }

  get status(): TclSchemaStatus {
    return this._status;
  }

  private set(s: TclSchemaStatus): void {
    this._status = s;
    this.changed.fire(s);
  }

  private key(): { version: string; family: string } | undefined {
    const { project, install } = this.service.state;
    const version = install?.version || install?.release;
    return project && version && project.device.family
      ? { version, family: project.device.family }
      : undefined;
  }

  private send(schema: TclSchema | undefined): Promise<void> {
    const params: TclSchemaParams = { schema, projectDir: this.service.state.project?.projectDir };
    return this.client.notify(TCL_SCHEMA_NOTIFICATION, params);
  }

  /** Re-evaluates after a project change (one at a time). */
  update(): Promise<void> {
    this.updating = this.updating.then(
      () => this.doUpdate(),
      () => this.doUpdate(),
    );
    return this.updating;
  }

  private async doUpdate(): Promise<void> {
    const key = this.key();
    if (!key) {
      this.set({ kind: "none" });
      await this.send(undefined);
      return;
    }
    const s = this._status;
    const have = s.kind === "none" ? undefined : s.schema;
    if (
      have &&
      have.liberoVersion === key.version &&
      have.family.toLowerCase() === key.family.toLowerCase()
    ) {
      await this.send(have);
      return;
    }
    const cached = await this.cache.get(key.version, key.family);
    if (cached) {
      this.set({ kind: "ready", schema: cached, fromCache: true });
      await this.send(cached);
      return;
    }
    const help = await this.readHelp();
    const fromHelp = buildTclSchema({ liberoVersion: key.version, family: key.family, help });
    this.set({ kind: "ready", schema: fromHelp, fromCache: false });
    await this.send(fromHelp);
    if (this.autoDump) {
      void this.rebuild(false);
    }
  }

  private async readHelp(): Promise<HelpCommands | undefined> {
    const install = this.service.state.install;
    if (!install) {
      return undefined;
    }
    try {
      return await readHelpCommands(helpDirOf(install.root));
    } catch (e) {
      this.log.warn(`Tcl commands: installed help not read (${e instanceof Error ? e.message : String(e)}).`);
      return undefined;
    }
  }

  /**
   * Runs the dump job and caches the merged schema. `force` drops the cached table first
   * (Libero: Rebuild Tcl Command Table).
   */
  async rebuild(force: boolean): Promise<void> {
    const key = this.key();
    const { project } = this.service.state;
    if (!key || !project) {
      return;
    }
    if (force) {
      await this.cache.delete(key.version, key.family);
    }
    const previous = this._status.kind === "ready" ? this._status.schema : undefined;
    this.set({ kind: "building", schema: previous });
    const work = await fs.mkdtemp(path.join(os.tmpdir(), "libero-tcl-"));
    try {
      const l = dumpLayout(work);
      const out = await this.jobs.runScript({
        title: "Read Libero's Tcl command table (a few seconds)",
        script: generateDumpScript(project.device, l),
      });
      if (!out.ran || !out.result.success) {
        if (!out.ran && out.reason === "busy") {
          this.dumpPending = true;
        } else {
          this.log.warn("Tcl commands: Libero's command table was not read; using the installed help only.");
        }
        if (previous) {
          this.set({ kind: "ready", schema: previous, fromCache: false });
        }
        return;
      }
      const schema = buildTclSchema({
        liberoVersion: key.version,
        family: key.family,
        help: await this.readHelp(),
        dump: await readDump(l),
      });
      await this.cache.put(schema);
      this.set({ kind: "ready", schema, fromCache: false });
      // The project may have changed while the job ran.
      const now = this.key();
      if (now && now.version === key.version && now.family.toLowerCase() === key.family.toLowerCase()) {
        await this.send(schema);
      }
      const count = (d?: object) => Object.keys(d ?? {}).length;
      this.log.info(
        `Tcl commands for ${key.family} (Libero ${key.version}): project ${count(schema.dialects.project)}, ` +
          `SmartTime ${count(schema.dialects.smarttime)}, FlashPro Express ${count(schema.dialects.flashpro)}, ` +
          `SmartDebug ${count(schema.dialects.smartdebug)}, SmartPower ${count(schema.dialects.smartpower)}.`,
      );
    } catch (e) {
      this.log.warn(`Tcl commands: ${e instanceof Error ? e.message : String(e)}`);
      if (previous) {
        this.set({ kind: "ready", schema: previous, fromCache: false });
      }
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }
  }

  dispose(): void {
    this.subs.forEach((d) => d.dispose());
  }
}
