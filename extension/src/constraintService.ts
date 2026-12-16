import * as vscode from "vscode";
import {
  activeAssociations,
  CONSTRAINT_CONTEXT_NOTIFICATION,
  helpDirOf,
  netlistPath,
  readIoStdKinds,
  type ConstraintContext,
  type IoStdKinds,
  type LiberoProject,
} from "@libero/core";
import type { DeviceService } from "./deviceService";
import type { HdlClient } from "./hdlClient";
import type { ProjectService } from "./projectService";

/** The PDC files checked together: the active root's place-and-route ones, else all of them. */
export function projectPdcFiles(project: LiberoProject): string[] {
  const associated = activeAssociations(project).placeAndRoute.filter((f) => /\.pdc$/i.test(f));
  if (associated.length > 0) {
    return associated;
  }
  return project.files
    .filter((f) => f.category === "constraint" && /^(io_pdc|fp_pdc)$/i.test(f.kind))
    .map((f) => f.path);
}

/** The SDC files whose clocks count: the active root's timing ones, else all of them. */
export function projectSdcFiles(project: LiberoProject): string[] {
  const associated = activeAssociations(project).timing.filter((f) => /\.sdc$/i.test(f));
  if (associated.length > 0) {
    return associated;
  }
  return project.files.filter((f) => f.category === "constraint" && /^sdc$/i.test(f.kind)).map((f) => f.path);
}

/** SDC files associated with synthesis and not with timing or place-and-route (RTL names). */
export function synthesisOnlySdcFiles(project: LiberoProject): string[] {
  const a = activeAssociations(project);
  const later = new Set([...a.timing, ...a.placeAndRoute]);
  return a.synthesis.filter((f) => /\.sdc$/i.test(f) && !later.has(f));
}

/**
 * Sends the language server what PDC and SDC editing needs (plan M6): the project's constraint
 * files, the device database, the help's single/differential table and the root module.
 */
export class ConstraintService implements vscode.Disposable {
  private readonly subs: vscode.Disposable[] = [];
  private kinds: { root: string; kinds?: IoStdKinds } | undefined;

  constructor(
    private readonly service: ProjectService,
    private readonly devices: DeviceService,
    private readonly client: HdlClient,
  ) {
    this.subs.push(
      service.onDidChange(() => void this.update()),
      devices.onDidChange(() => void this.update()),
    );
    // A new synthesized netlist changes the names SDC get_cells, get_pins and get_nets can use.
    const vm = vscode.workspace.createFileSystemWatcher("**/synthesis/*.vm");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void this.update(), 500);
    };
    this.subs.push(vm, vm.onDidCreate(later), vm.onDidChange(later), vm.onDidDelete(later));
  }

  /** The context for the current project (exported for tests). */
  async context(): Promise<ConstraintContext> {
    const { project, install } = this.service.state;
    if (!project) {
      return { pdcFiles: [], sdcFiles: [] };
    }
    if (install && this.kinds?.root !== install.root) {
      this.kinds = { root: install.root, kinds: await readIoStdKinds(helpDirOf(install.root)) };
    }
    const root = project.activeRoot?.module;
    const rootFile = project.modules.find((m) => m.ref.module === root)?.file;
    const hdlFiles = project.files.filter((f) => f.category === "hdl").map((f) => f.path);
    return {
      projectDir: project.projectDir,
      pdcFiles: projectPdcFiles(project),
      sdcFiles: projectSdcFiles(project),
      device: this.devices.database,
      ioStdKinds: this.kinds?.kinds,
      top: root
        ? { name: root, files: rootFile ? [rootFile, ...hdlFiles.filter((f) => f !== rootFile)] : hdlFiles }
        : undefined,
      netlist: root ? { file: netlistPath(project.projectDir, root), hdlFiles } : undefined,
      synthesisOnlySdc: synthesisOnlySdcFiles(project),
    };
  }

  async update(): Promise<void> {
    await this.client.notify(CONSTRAINT_CONTEXT_NOTIFICATION, await this.context());
  }

  dispose(): void {
    this.subs.forEach((s) => s.dispose());
  }
}
