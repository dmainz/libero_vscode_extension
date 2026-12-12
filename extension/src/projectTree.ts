import {
  activeAssociations,
  formatModuleRef,
  toolsForConstraint,
  type ConstraintTool,
  type LiberoProject,
  type ProjectFile,
} from "@libero/core";
import * as path from "node:path";
import * as vscode from "vscode";
import type { DeviceService } from "./deviceService";
import type { ProjectService, ProjectState } from "./projectService";

const TOOL_LABELS: Record<ConstraintTool, string> = {
  synthesis: "Synthesis",
  placeAndRoute: "Place and Route",
  timing: "Timing Verification",
};

/** A node in the read-only project tree. Children are computed eagerly; projects are small. */
export class Node extends vscode.TreeItem {
  constructor(
    label: string,
    readonly children: Node[] = [],
    collapsed = vscode.TreeItemCollapsibleState.Collapsed,
  ) {
    super(label, children.length > 0 ? collapsed : vscode.TreeItemCollapsibleState.None);
  }
}

export class ProjectTreeProvider implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private roots: Node[] = [];
  private readonly sub: vscode.Disposable;

  private readonly deviceSub?: vscode.Disposable;

  constructor(
    private readonly service: ProjectService,
    private readonly devices?: DeviceService,
  ) {
    const rebuild = () => {
      this.roots = buildTree(this.service.state, this.devices);
      this.emitter.fire(undefined);
    };
    this.sub = service.onDidChange(rebuild);
    this.deviceSub = devices?.onDidChange(rebuild);
    this.roots = buildTree(service.state, devices);
  }

  getTreeItem(n: Node): vscode.TreeItem {
    return n;
  }

  getChildren(n?: Node): Node[] {
    return n ? n.children : this.roots;
  }

  /** Exposed for tests. */
  get rootNodes(): readonly Node[] {
    return this.roots;
  }

  dispose() {
    this.sub.dispose();
    this.deviceSub?.dispose();
    this.emitter.dispose();
  }
}

export function buildTree(state: ProjectState, devices?: DeviceService): Node[] {
  const { project, error } = state;
  if (error) {
    const n = new Node("Could not read project");
    n.description = error;
    n.iconPath = new vscode.ThemeIcon("error");
    return [n];
  }
  if (!project) {
    return [];
  }
  const E = vscode.TreeItemCollapsibleState.Expanded;
  const assoc = activeAssociations(project);
  const userHdl = project.files.filter((f) => f.category === "hdl" && !f.generated);
  const stimulus = project.files.filter((f) => f.category === "stimulus" && !f.generated);
  const constraints = project.files.filter((f) => f.category === "constraint");

  const nodes: Node[] = [
    group("Device", "circuit-board", deviceNodes(project, devices), E, deviceSummary(project)),
    group("Libero", "versions", liberoNodes(state)),
    leaf(
      "Root module",
      project.activeRoot ? formatModuleRef(project.activeRoot) : "not set",
      "symbol-namespace",
    ),
    group(
      "HDL sources",
      "file-code",
      userHdl.map((f) => fileNode(f, project)),
      E,
      String(userHdl.length),
    ),
    group(
      "Stimulus",
      "beaker",
      stimulus.map((f) => fileNode(f, project)),
      undefined,
      String(stimulus.length),
    ),
    group(
      "Constraints",
      "symbol-ruler",
      constraints.map((f) => constraintNode(f, project)),
      E,
      `${constraints.length} · ${Object.values(assoc).some((l) => l.length) ? "associated" : "no associations"}`,
    ),
    group(
      "Components",
      "package",
      project.components.map((c) => {
        const files = c.manifest?.hdlSources ?? [];
        const n = new Node(
          c.name,
          files.map((p) => pathNode(p, project.projectDir)),
        );
        n.iconPath = new vscode.ThemeIcon("symbol-module");
        n.description = c.manifest ? `${files.length} HDL file(s)` : "no manifest";
        n.tooltip = c.cxfPath;
        n.contextValue = "component";
        return n;
      }),
      undefined,
      String(project.components.length),
    ),
  ];
  if (project.warnings.length > 0) {
    nodes.push(
      group(
        "Warnings",
        "warning",
        project.warnings.map((w) => leaf(w, undefined, "warning")),
        E,
      ),
    );
  }
  return nodes;
}

function deviceSummary(p: LiberoProject): string {
  return [p.device.die, p.device.package, p.device.speed].filter(Boolean).join(" ");
}

function deviceNodes(p: LiberoProject, devices?: DeviceService): Node[] {
  const d = p.device;
  const db = devices?.describe();
  const dbNode = db ? leaf(db.label, db.description, "database") : undefined;
  if (dbNode) {
    dbNode.tooltip = db?.tooltip;
    dbNode.command = { command: "libero.rebuildDeviceDatabase", title: "Rebuild Device Database" };
  }
  return [
    ...(dbNode ? [dbNode] : []),
    leaf("Family", d.family),
    leaf("Die", d.die),
    leaf("Package", d.package),
    leaf("Speed", d.speed),
    leaf("Core voltage", d.coreVoltage ? `${d.coreVoltage} V` : ""),
    leaf("Temperature range", d.temperatureRange),
    leaf("Default I/O standard", d.defaultIoStandard),
    leaf(
      "HDL",
      [p.hdl.language, p.hdl.language === "VHDL" ? p.hdl.vhdlMode : p.hdl.verilogMode]
        .filter(Boolean)
        .join(" · "),
    ),
  ];
}

function liberoNodes(s: ProjectState): Node[] {
  const p = s.project!;
  const saved = leaf("Saved by", p.liberoVersion || p.liberoRelease || "unknown");
  const install = s.install
    ? leaf("Install", s.install.version || s.install.release || s.install.root)
    : leaf("Install", "not found — set libero.installPath", "warning");
  if (s.install) {
    install.tooltip = s.install.root;
    install.command = { command: "libero.showInstall", title: "Show Libero Install" };
  }
  const nodes = [saved, install];
  if (s.versionRelation === "projectOlder") {
    nodes.push(leaf("Version", "project is older: opening converts it", "warning"));
  } else if (s.versionRelation === "projectNewer") {
    nodes.push(leaf("Version", "project is newer than the install", "error"));
  } else if (s.versionRelation === "same") {
    nodes.push(leaf("Version", "match", "pass"));
  }
  return nodes;
}

function fileNode(f: ProjectFile, p: LiberoProject): Node {
  const n = pathNode(f.path, p.projectDir);
  const tags = [f.origin === "linked" ? "linked" : "", f.state === "ood" ? "out of date" : ""].filter(
    Boolean,
  );
  n.description = [n.description, ...tags].filter(Boolean).join(" · ");
  n.tooltip = new vscode.MarkdownString(`${f.path}\n\nKind: \`${f.kind}\` · ${f.origin}`);
  n.contextValue = `file.${f.category}`;
  return n;
}

function constraintNode(f: ProjectFile, p: LiberoProject): Node {
  const n = fileNode(f, p);
  const tools = toolsForConstraint(p, f.path);
  const used = tools.length > 0 ? tools.map((t) => TOOL_LABELS[t]).join(", ") : "not associated";
  n.description = [f.kind, used, f.origin === "linked" ? "linked" : ""].filter(Boolean).join(" · ");
  return n;
}

function pathNode(abs: string, projectDir: string): Node {
  const n = new Node(path.basename(abs));
  const rel = path.relative(projectDir, abs);
  n.description = rel.startsWith("..")
    ? path.dirname(abs)
    : path.dirname(rel) === "."
      ? ""
      : path.dirname(rel);
  n.resourceUri = vscode.Uri.file(abs);
  n.command = { command: "vscode.open", title: "Open", arguments: [vscode.Uri.file(abs)] };
  return n;
}

function leaf(label: string, description?: string, icon?: string): Node {
  const n = new Node(label);
  n.description = description || "—";
  if (icon) {
    n.iconPath = new vscode.ThemeIcon(icon);
  }
  return n;
}

function group(
  label: string,
  icon: string,
  children: Node[],
  state = vscode.TreeItemCollapsibleState.Collapsed,
  description?: string,
): Node {
  const n = new Node(label, children, state);
  n.iconPath = new vscode.ThemeIcon(icon);
  n.description = description;
  return n;
}
