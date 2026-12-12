import { buildJob, FLOW_STEPS, type FlowStepId } from "@libero/core";
import * as vscode from "vscode";
import { exportOptions } from "./commands";
import type { JobRunner } from "./jobRunner";
import type { ProjectService } from "./projectService";

export const TASK_TYPE = "libero";

export interface LiberoTaskDefinition extends vscode.TaskDefinition {
  type: typeof TASK_TYPE;
  /** A flow step id, or "buildAll" for every step through the export. */
  step: FlowStepId | "buildAll";
}

/** Flow steps as VS Code tasks (Terminal > Run Task > libero). */
export class LiberoTaskProvider implements vscode.TaskProvider {
  constructor(
    private readonly service: ProjectService,
    private readonly jobs: JobRunner,
  ) {}

  provideTasks(): vscode.Task[] {
    if (!this.service.state.project) {
      return [];
    }
    const defs: LiberoTaskDefinition[] = [
      { type: TASK_TYPE, step: "buildAll" },
      ...FLOW_STEPS.map((s) => ({ type: TASK_TYPE, step: s.id }) as LiberoTaskDefinition),
    ];
    return defs.map((d) => this.task(d));
  }

  resolveTask(task: vscode.Task): vscode.Task | undefined {
    const def = task.definition as LiberoTaskDefinition;
    return def.step ? this.task(def, task.scope) : undefined;
  }

  private task(
    def: LiberoTaskDefinition,
    scope: vscode.TaskScope | vscode.WorkspaceFolder = vscode.TaskScope.Workspace,
  ) {
    const label =
      def.step === "buildAll"
        ? "Build to programming file"
        : FLOW_STEPS.find((s) => s.id === def.step)?.label;
    const task = new vscode.Task(
      def,
      scope,
      label ?? def.step,
      TASK_TYPE,
      new vscode.CustomExecution(async () => new JobTerminal(this.service, this.jobs, def)),
    );
    task.group = def.step === "buildAll" ? vscode.TaskGroup.Build : undefined;
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, clear: true };
    return task;
  }
}

class JobTerminal implements vscode.Pseudoterminal {
  private readonly writeEmitter = new vscode.EventEmitter<string>();
  private readonly closeEmitter = new vscode.EventEmitter<number>();
  readonly onDidWrite = this.writeEmitter.event;
  readonly onDidClose = this.closeEmitter.event;
  private readonly ac = new AbortController();

  constructor(
    private readonly service: ProjectService,
    private readonly jobs: JobRunner,
    private readonly def: LiberoTaskDefinition,
  ) {}

  open(): void {
    void this.run();
  }

  close(): void {
    this.ac.abort();
  }

  private async run() {
    const p = this.service.state.project;
    if (!p) {
      this.writeEmitter.fire("No Libero project is open.\r\n");
      this.closeEmitter.fire(1);
      return;
    }
    const step = this.def.step;
    const all = step === "buildAll";
    const target: FlowStepId = step === "buildAll" ? "exportProgrammingFile" : step;
    const label = all
      ? "Build to programming file"
      : (FLOW_STEPS.find((s) => s.id === target)?.label ?? target);
    const out = await this.jobs.run({
      title: label,
      spec: buildJob(p.prjxPath, p.name, target, { explicitUpstream: all, export: exportOptions() }),
      signal: this.ac.signal,
      onOutput: (t) => this.writeEmitter.fire(t.replace(/\r?\n/g, "\r\n")),
    });
    if (!out.ran) {
      this.writeEmitter.fire(`Not run: ${out.reason}\r\n`);
    }
    this.closeEmitter.fire(out.ran && out.result.success ? 0 : 1);
  }
}
