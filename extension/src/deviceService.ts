import {
  checkIoConstraints,
  DeviceCache,
  deviceKey,
  generateHarvestScript,
  harvestLayout,
  prepareHarvest,
  readHarvest,
  sameKey,
  userIoPins,
  type DeviceDatabase,
  type DeviceKey,
  type FitIssue,
} from "@libero/core";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { JobRunner } from "./jobRunner";
import type { ProjectService } from "./projectService";

export type DeviceStatus =
  | { kind: "none" }
  | { kind: "building"; key: DeviceKey }
  | { kind: "ready"; key: DeviceKey; db: DeviceDatabase; fromCache: boolean }
  | { kind: "failed"; key: DeviceKey; message: string };

const LAST_KEY = "libero.device.lastKey";

/**
 * Device service (plan, M3): the device comes from the project model; its database is built
 * once per (Libero version, family, die, package) from a throwaway Libero project and cached
 * in global storage. When the project's device changes, the database is rebuilt and I/O
 * constraints that no longer fit are listed in the Problems panel.
 */
export class DeviceService implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<DeviceStatus>();
  readonly onDidChange = this.emitter.event;
  private readonly diagnostics = vscode.languages.createDiagnosticCollection("libero-device");
  private readonly cache: DeviceCache;
  private readonly sub: vscode.Disposable;
  private readonly saveSub: vscode.Disposable;
  private _status: DeviceStatus = { kind: "none" };
  private building?: Promise<void>;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly service: ProjectService,
    private readonly jobs: JobRunner,
    /** Build automatically when a project's database is missing. Off in extension tests. */
    private readonly autoBuild: boolean,
  ) {
    this.cache = new DeviceCache(path.join(context.globalStorageUri.fsPath, "devices"));
    this.sub = service.onDidChange(() => void this.update());
    this.saveSub = vscode.workspace.onDidSaveTextDocument((doc) => void this.onSaved(doc));
  }

  /** Re-checks I/O constraints when a project PDC file is saved. */
  private async onSaved(doc: vscode.TextDocument): Promise<void> {
    const db = this.database;
    const project = this.service.state.project;
    if (!db || !project) {
      return;
    }
    const saved = path.resolve(doc.uri.fsPath);
    const isPdc = project.files.some(
      (f) => f.category === "constraint" && /pdc$/i.test(f.kind) && path.resolve(f.path) === saved,
    );
    if (isPdc) {
      await this.checkConstraints(db);
    }
  }

  get status(): DeviceStatus {
    return this._status;
  }

  /** The ready database for the active project, if any. */
  get database(): DeviceDatabase | undefined {
    return this._status.kind === "ready" ? this._status.db : undefined;
  }

  private currentKey(): DeviceKey | undefined {
    const { project, install } = this.service.state;
    const version = install?.version || install?.release;
    if (!project || !version || !project.device.die || !project.device.package) {
      return undefined;
    }
    return deviceKey(version, project.device);
  }

  /** Re-evaluates after a project change: serve from cache, or build when allowed. */
  async update(): Promise<void> {
    const key = this.currentKey();
    if (!key) {
      this.set({ kind: "none" });
      return;
    }
    const s = this._status;
    if ((s.kind === "ready" || s.kind === "building") && sameKey(s.key, key)) {
      return;
    }
    const cached = await this.cache.get(key);
    if (cached) {
      this.set({ kind: "ready", key, db: cached, fromCache: true });
      await this.afterReady(cached);
      return;
    }
    if (this.autoBuild) {
      await this.build();
    } else {
      this.set({ kind: "failed", key, message: "Not built yet. Run Libero: Rebuild Device Database." });
    }
  }

  /** Builds (or rebuilds) the database for the active project's device. */
  async build(force = false): Promise<void> {
    if (this.building) {
      return this.building;
    }
    this.building = this.doBuild(force).finally(() => (this.building = undefined));
    return this.building;
  }

  private async doBuild(force: boolean): Promise<void> {
    const key = this.currentKey();
    const { project, install } = this.service.state;
    if (!key || !project || !install) {
      return;
    }
    if (force) {
      await this.cache.delete(key);
    }
    this.set({ kind: "building", key });
    const work = await fs.mkdtemp(path.join(os.tmpdir(), "libero-devdb-"));
    try {
      const layout = harvestLayout(work);
      await prepareHarvest(layout);
      const out = await this.jobs.runScript({
        title: `Build device database (${project.device.die} ${project.device.package}, about a minute)`,
        script: generateHarvestScript(project.device, layout),
      });
      if (!out.ran) {
        const message =
          out.reason === "busy"
            ? "Another Libero job is running; rebuild when it ends."
            : `Not run (${out.reason}).`;
        this.set({ kind: "failed", key, message });
        return;
      }
      if (!out.result.success) {
        const why = out.result.cancelled
          ? "Cancelled."
          : (out.result.parsed.messages.find((m) => m.severity === "error")?.message ?? "Libero job failed.");
        this.set({ kind: "failed", key, message: why });
        void vscode.window
          .showErrorMessage(`Libero: device database not built: ${why}`, "Show Log")
          .then((c) => {
            if (c) {
              this.jobs.showLog();
            }
          });
        return;
      }
      const db = await readHarvest(layout, key, install.root);
      await this.cache.put(db);
      this.set({ kind: "ready", key, db, fromCache: false });
      await this.afterReady(db);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.set({ kind: "failed", key, message });
      void vscode.window.showErrorMessage(`Libero: device database not built: ${message}`);
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }
  }

  /** Checks constraints when the device differs from the one this project last had. */
  private async afterReady(db: DeviceDatabase): Promise<void> {
    const project = this.service.state.project;
    if (!project) {
      return;
    }
    const stateKey = `${LAST_KEY}:${project.prjxPath}`;
    const last = this.context.workspaceState.get<DeviceKey>(stateKey);
    await this.context.workspaceState.update(stateKey, db.key);
    const deviceChanged =
      last !== undefined &&
      (last.die.toUpperCase() !== db.key.die.toUpperCase() ||
        last.package.toUpperCase() !== db.key.package.toUpperCase());
    const issues = await this.checkConstraints(db);
    if (deviceChanged && issues.length > 0) {
      void vscode.window
        .showWarningMessage(
          `Libero: the device changed to ${db.key.die} ${db.key.package}; ${issues.length} I/O constraint(s) no longer fit.`,
          "Show Problems",
        )
        .then((c) => c && vscode.commands.executeCommand("workbench.actions.view.problems"));
    }
  }

  /** Publishes fit problems for the project's PDC files; returns them. */
  async checkConstraints(db: DeviceDatabase): Promise<FitIssue[]> {
    const project = this.service.state.project;
    this.diagnostics.clear();
    if (!project) {
      return [];
    }
    const all: FitIssue[] = [];
    for (const f of project.files) {
      if (f.category !== "constraint" || !/pdc$/i.test(f.kind)) {
        continue;
      }
      let text: string;
      try {
        text = await fs.readFile(f.path, "utf8");
      } catch {
        continue;
      }
      const issues = checkIoConstraints(f.path, text, db);
      all.push(...issues);
      if (issues.length > 0) {
        this.diagnostics.set(
          vscode.Uri.file(f.path),
          issues.map((i) => {
            const d = new vscode.Diagnostic(
              new vscode.Range(i.line - 1, 0, i.line - 1, Number.MAX_SAFE_INTEGER),
              i.message,
              vscode.DiagnosticSeverity.Error,
            );
            d.source = "Libero device";
            return d;
          }),
        );
      }
    }
    return all;
  }

  /** One-line summary for the project view. */
  describe(): { label: string; description: string; tooltip?: string } {
    const s = this._status;
    switch (s.kind) {
      case "none":
        return { label: "Device database", description: "no project device" };
      case "building":
        return { label: "Device database", description: "building…" };
      case "failed":
        return { label: "Device database", description: "not built", tooltip: s.message };
      case "ready":
        return {
          label: "Device database",
          description: `${userIoPins(s.db).length} user I/O, ${s.db.banks.length} banks`,
          tooltip: `${s.db.reportDevice.die} ${s.db.reportDevice.package}, Libero ${s.key.liberoVersion}; built ${new Date(s.db.builtAt).toLocaleString()}${s.db.sources.ioStandards ? "" : "; I/O standards not found in the installed help"}`,
        };
    }
  }

  private set(s: DeviceStatus) {
    this._status = s;
    this.emitter.fire(s);
  }

  dispose() {
    this.sub.dispose();
    this.saveSub.dispose();
    this.emitter.dispose();
    this.diagnostics.dispose();
  }
}
