import * as path from "node:path";
import * as vscode from "vscode";
import { registerCommands } from "./commands";
import { DeviceService } from "./deviceService";
import { HdlClient, showSetup } from "./hdlClient";
import { JobRunner } from "./jobRunner";
import { ProjectService } from "./projectService";
import { ProjectTreeProvider } from "./projectTree";
import { LiberoTaskProvider, TASK_TYPE } from "./tasks";
import { TclSchemaService } from "./tclSchemaService";
import { ConstraintService } from "./constraintService";
import { NewProjectCommands } from "./newProject";
import { BuildSummaryPanel, ReportService, ReportStatus, ReportTreeProvider } from "./reportService";

export interface LiberoApi {
  readonly service: ProjectService;
  readonly tree: ProjectTreeProvider;
  readonly jobs: JobRunner;
  readonly devices: DeviceService;
  readonly hdl: HdlClient;
  readonly tcl: TclSchemaService;
  readonly constraints: ConstraintService;
  readonly reports: ReportService;
  readonly reportTree: ReportTreeProvider;
  readonly summary: BuildSummaryPanel;
}

export async function activate(context: vscode.ExtensionContext): Promise<LiberoApi> {
  const log = vscode.window.createOutputChannel("Libero", { log: true });
  const service = new ProjectService(context, log);
  const jobs = new JobRunner(service);
  const devices = new DeviceService(
    context,
    service,
    jobs,
    context.extensionMode !== vscode.ExtensionMode.Test &&
      vscode.workspace.getConfiguration("libero").get<boolean>("deviceDatabase.autoBuild", true),
  );
  const tree = new ProjectTreeProvider(service, devices);
  // Extension tests open a read-only fixture; LIBERO_TEST_WRITE_SERVER_CONFIGS=1 lets a test that
  // works on a scratch copy exercise the config writer.
  const hdl = new HdlClient(
    context,
    service,
    log,
    context.extensionMode !== vscode.ExtensionMode.Test ||
      process.env.LIBERO_TEST_WRITE_SERVER_CONFIGS === "1",
  );
  const tcl = new TclSchemaService(
    context,
    service,
    jobs,
    hdl,
    log,
    context.extensionMode !== vscode.ExtensionMode.Test &&
      vscode.workspace.getConfiguration("libero").get<boolean>("deviceDatabase.autoBuild", true),
  );
  jobs.onDidChangeRunning((r) => void vscode.commands.executeCommand("setContext", "libero.jobRunning", r));
  const reports = new ReportService(service, jobs);
  const reportTree = new ReportTreeProvider(reports);
  const summary = new BuildSummaryPanel(reports);

  context.subscriptions.push(
    log,
    service,
    tree,
    jobs,
    devices,
    hdl,
    tcl,
    reports,
    reportTree,
    summary,
    new ReportStatus(reports),
    vscode.window.registerTreeDataProvider("libero.reports", reportTree),
    vscode.commands.registerCommand("libero.showBuildSummary", () => summary.show()),
    vscode.commands.registerCommand("libero.refreshReports", () => reports.update()),
    vscode.commands.registerCommand("libero.goToTimingPin", (pin: string) => reports.goToPin(pin)),
    vscode.commands.registerCommand("libero.openReport", (n?: vscode.TreeItem) => {
      if (n?.resourceUri) {
        void vscode.commands.executeCommand("vscode.open", n.resourceUri);
      }
    }),
    ...registerCommands(service, jobs),
    ...new NewProjectCommands(service, jobs).register(),
    vscode.commands.registerCommand("libero.rebuildDeviceDatabase", () => devices.build(true)),
    vscode.commands.registerCommand("libero.rebuildTclSchema", () => tcl.rebuild(true)),
    vscode.tasks.registerTaskProvider(TASK_TYPE, new LiberoTaskProvider(service, jobs)),
    projectView(service, tree),
    vscode.commands.registerCommand("libero.showSetup", () => showSetup()),
    vscode.commands.registerCommand("libero.installSlangServer", () => hdl.installSlangServer()),
    vscode.commands.registerCommand("libero.refreshProject", () => service.refresh()),
    vscode.commands.registerCommand("libero.selectProject", () => service.pick()),
    vscode.commands.registerCommand("libero.openProjectFile", async () => {
      const p = service.state.project?.prjxPath;
      if (p) {
        await vscode.window.showTextDocument(vscode.Uri.file(p), { preview: true });
      }
    }),
    vscode.commands.registerCommand("libero.showInstall", () => {
      const i = service.state.install;
      if (!i) {
        void vscode.window
          .showWarningMessage(
            "No Libero install found. Set libero.installPath to the install folder.",
            "Open Settings",
          )
          .then(
            (c) => c && vscode.commands.executeCommand("workbench.action.openSettings", "libero.installPath"),
          );
        return;
      }
      void vscode.window.showInformationMessage(
        `Libero ${i.version || i.release} at ${i.root} (found via ${i.source}).`,
      );
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => service.refresh()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("libero.installPath")) {
        void service.refresh();
      }
    }),
  );

  await service.refresh();
  // Serve the device database from the cache, or start building it, without delaying activation.
  void devices.update();
  hdl.start().catch((e: unknown) => log.error(`Libero language server did not start: ${String(e)}`));
  void tcl.update();
  void reports.update();
  const constraints = new ConstraintService(service, devices, hdl);
  context.subscriptions.push(constraints);
  void constraints.update();
  return { service, tree, jobs, devices, hdl, tcl, constraints, reports, reportTree, summary };
}

export function deactivate() {}

/**
 * The Libero Project view, headed by the active project's name ("project1", or
 * "project1 — build/project1" when the workspace holds several), so a switch shows.
 */
function projectView(service: ProjectService, tree: ProjectTreeProvider): vscode.Disposable {
  const view = vscode.window.createTreeView("libero.project", { treeDataProvider: tree });
  const show = () => {
    const prjx = service.state.project?.prjxPath;
    if (!prjx) {
      view.description = undefined;
      return;
    }
    const name = path.basename(prjx, ".prjx");
    const dir = vscode.workspace.asRelativePath(path.dirname(prjx), false);
    view.description =
      service.state.candidates.length > 1 && dir !== path.dirname(prjx) && dir !== "" && dir !== "."
        ? `${name} — ${dir}`
        : name;
  };
  show();
  const sub = service.onDidChange(show);
  return vscode.Disposable.from(view, sub);
}
