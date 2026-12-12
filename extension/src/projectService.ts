import {
  discoverInstall,
  findProjects,
  readProject,
  relateVersions,
  type LiberoInstall,
  type LiberoProject,
  type VersionRelation,
} from "@libero/core";
import * as path from "node:path";
import * as vscode from "vscode";

const ACTIVE_KEY = "libero.activeProject";

export interface ProjectState {
  /** Every .prjx found in the workspace. */
  candidates: string[];
  project?: LiberoProject;
  /** Set when the active .prjx could not be read. */
  error?: string;
  install?: LiberoInstall;
  versionRelation: VersionRelation;
}

/**
 * Owns the active project: finds .prjx files, remembers the user's choice per
 * workspace (workspaceState, not a setting: it is not a Libero setting), reads the
 * model, and re-reads it when the .prjx changes on disk (batch job or Libero GUI).
 */
export class ProjectService implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<ProjectState>();
  readonly onDidChange = this.emitter.event;
  private watcher?: vscode.FileSystemWatcher;
  private reloadTimer?: NodeJS.Timeout;
  private warnedFor?: string;
  private _state: ProjectState = { candidates: [], versionRelation: "unknown" };

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly log: vscode.LogOutputChannel,
  ) {}

  get state(): ProjectState {
    return this._state;
  }

  /** Re-scan the workspace, discover the install, and load the active project. */
  async refresh(): Promise<ProjectState> {
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const candidates = await findProjects(roots);
    const install = await this.findInstall();
    const remembered = this.context.workspaceState.get<string>(ACTIVE_KEY);
    const active = candidates.includes(remembered ?? "") ? remembered : candidates[0];
    this.log.info(`Found ${candidates.length} project(s); active: ${active ?? "none"}`);
    await this.load(active, candidates, install);
    return this._state;
  }

  /** Let the user choose among several .prjx files. */
  async pick(): Promise<void> {
    const { candidates } = this._state;
    if (candidates.length === 0) {
      void vscode.window.showInformationMessage("No Libero project (.prjx) found in this workspace.");
      return;
    }
    const current = this._state.project?.prjxPath;
    const items = candidates.map((p) => ({
      label: path.basename(p, ".prjx"),
      description: vscode.workspace.asRelativePath(p),
      picked: p === current,
      prjx: p,
    }));
    const choice = await vscode.window.showQuickPick(items, {
      placeHolder: "Select the active Libero project",
    });
    if (choice) {
      await this.context.workspaceState.update(ACTIVE_KEY, choice.prjx);
      await this.load(choice.prjx, candidates, this._state.install);
    }
  }

  private async findInstall(): Promise<LiberoInstall | undefined> {
    const setting = vscode.workspace.getConfiguration("libero").get<string>("installPath") || undefined;
    const install = await discoverInstall(setting);
    if (install) {
      this.log.info(
        `Libero ${install.version || install.release || "(unknown version)"} at ${install.root} (${install.source})`,
      );
    } else {
      this.log.warn(
        setting ? `No Libero install found at libero.installPath: ${setting}` : "No Libero install found.",
      );
    }
    return install;
  }

  private async load(prjx: string | undefined, candidates: string[], install: LiberoInstall | undefined) {
    let project: LiberoProject | undefined;
    let error: string | undefined;
    if (prjx) {
      try {
        project = await readProject(prjx);
        project.warnings.forEach((w) => this.log.warn(w));
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        this.log.error(`Could not read ${prjx}: ${error}`);
      }
    }
    const versionRelation =
      project && install
        ? relateVersions(project.liberoRelease, install.release || install.version)
        : "unknown";
    this._state = { candidates, project, error, install, versionRelation };
    this.watch(prjx);
    await vscode.commands.executeCommand("setContext", "libero.hasProject", !!prjx);
    await vscode.commands.executeCommand("setContext", "libero.projectCount", candidates.length);
    this.warnOnVersionMismatch();
    this.emitter.fire(this._state);
  }

  private watch(prjx: string | undefined) {
    this.watcher?.dispose();
    this.watcher = undefined;
    if (!prjx) {
      return;
    }
    const pattern = new vscode.RelativePattern(vscode.Uri.file(path.dirname(prjx)), path.basename(prjx));
    this.watcher = vscode.workspace.createFileSystemWatcher(pattern);
    const schedule = () => {
      // Libero writes the .prjx in several steps; wait for it to settle.
      clearTimeout(this.reloadTimer);
      this.reloadTimer = setTimeout(() => {
        this.log.info(`${path.basename(prjx)} changed; reloading.`);
        void this.load(prjx, this._state.candidates, this._state.install);
      }, 500);
    };
    this.watcher.onDidChange(schedule);
    this.watcher.onDidCreate(schedule);
    this.watcher.onDidDelete(() => void this.refresh());
  }

  private warnOnVersionMismatch() {
    const { project, install, versionRelation } = this._state;
    if (!project || !install || this.warnedFor === project.prjxPath) {
      return;
    }
    let message: string | undefined;
    if (versionRelation === "projectOlder") {
      message = `${project.name} was saved by Libero ${project.liberoRelease}; the install is ${install.release}. Opening it in this install converts it to ${install.release}; back it up first.`;
    } else if (versionRelation === "projectNewer") {
      message = `${project.name} was saved by Libero ${project.liberoRelease}, newer than the install (${install.release}). This install cannot open it.`;
    }
    if (message) {
      this.warnedFor = project.prjxPath;
      this.log.warn(message);
      void vscode.window.showWarningMessage(message);
    }
  }

  dispose() {
    clearTimeout(this.reloadTimer);
    this.watcher?.dispose();
    this.emitter.dispose();
  }
}
