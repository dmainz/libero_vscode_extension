import * as vscode from "vscode";
import { registerCommands } from "./commands";
import { JobRunner } from "./jobRunner";
import { ProjectService } from "./projectService";
import { ProjectTreeProvider } from "./projectTree";
import { LiberoTaskProvider, TASK_TYPE } from "./tasks";

export interface LiberoApi {
  readonly service: ProjectService;
  readonly tree: ProjectTreeProvider;
  readonly jobs: JobRunner;
}

export async function activate(context: vscode.ExtensionContext): Promise<LiberoApi> {
  const log = vscode.window.createOutputChannel("Libero", { log: true });
  const service = new ProjectService(context, log);
  const tree = new ProjectTreeProvider(service);
  const jobs = new JobRunner(service);
  jobs.onDidChangeRunning((r) => void vscode.commands.executeCommand("setContext", "libero.jobRunning", r));

  context.subscriptions.push(
    log,
    service,
    tree,
    jobs,
    ...registerCommands(service, jobs),
    vscode.tasks.registerTaskProvider(TASK_TYPE, new LiberoTaskProvider(service, jobs)),
    vscode.window.registerTreeDataProvider("libero.project", tree),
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
  return { service, tree, jobs };
}

export function deactivate() {}
