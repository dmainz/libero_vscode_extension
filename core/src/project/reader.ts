import { promises as fs } from "node:fs";
import * as path from "node:path";
import { parseManifest } from "./manifest";
import {
  CONSTRAINT_KINDS,
  type Component,
  type ConstraintAssociations,
  type ConstraintKind,
  type ConstraintTool,
  type DesignModule,
  type FileCategory,
  type LiberoProject,
  type ModuleRef,
  type ProjectFile,
} from "./model";
import {
  childLists,
  findList,
  parsePrjx,
  rawLines,
  splitPathKind,
  valueRecords,
  type PrjxDocument,
} from "./prjx";

const PROJECT_PREFIX = "<project>/";

/** NewModulesInfo list names → tools. Verified against a 2026.1 project (organize_tool_files output). */
const ASSOCIATION_LISTS: Record<string, ConstraintTool> = {
  SynthesisConstraints: "synthesis",
  PNRConstraints: "placeAndRoute",
  TimingConstraints: "timing",
};

export interface ReadOptions {
  /** Reads a component manifest; return undefined if it does not exist. Defaults to the file system. */
  readManifest?: (absPath: string) => Promise<string | undefined>;
}

/** Read a project from disk. */
export async function readProject(prjxPath: string, options: ReadOptions = {}): Promise<LiberoProject> {
  const abs = path.resolve(prjxPath);
  const text = await fs.readFile(abs, "utf8");
  const readManifest = options.readManifest ?? readIfExists;
  const project = buildProject(text, abs);
  await Promise.all(
    project.components.map(async (c) => {
      const manifestPath = path.join(path.dirname(c.cxfPath), `${c.name}_manifest.txt`);
      const manifestText = await readManifest(manifestPath);
      if (manifestText !== undefined) {
        c.manifest = parseManifest(manifestText, manifestPath);
      }
    }),
  );
  return project;
}

/** Build the model from .prjx text. Pure; does not touch the file system. */
export function buildProject(text: string, prjxPath: string): LiberoProject {
  const doc = parsePrjx(text);
  const projectDir = path.dirname(prjxPath);
  const warnings: string[] = [];
  const key = (k: string) => doc.keys.get(k) ?? "";

  const resolve = (raw: string) => resolvePath(raw, projectDir, doc);

  if (key("UseRootLocationForLinkedFiles") === "TRUE") {
    warnings.push(
      "Project uses a root location for linked files; linked paths are resolved as written and may be wrong.",
    );
  }

  const files = readFiles(doc, resolve);
  return {
    prjxPath,
    projectDir,
    name: path.basename(prjxPath, path.extname(prjxPath)),
    liberoRelease: key("LIBERO"),
    liberoVersion: key("CAPTURE"),
    recordedLocation: key("ProjectLocation"),
    device: {
      family: key("VendorTechnology_Family"),
      die: key("VendorTechnology_Die"),
      package: key("VendorTechnology_Package"),
      speed: key("VendorTechnology_Speed"),
      coreVoltage: key("VendorTechnology_DieVoltage"),
      temperatureRange: key("VendorTechnology_TEMPR"),
      partRange: key("VendorTechnology_PART_RANGE"),
      defaultIoStandard: key("VendorTechnology_IO_DEFT_STD"),
    },
    hdl: {
      language: key("HDLTechnology"),
      verilogMode: key("VERILOGMODE"),
      vhdlMode: key("VHDLMODE"),
    },
    activeRoot: parseModuleRef(key("ActiveRoot")),
    files,
    components: readComponents(files),
    associations: readAssociations(doc, resolve),
    libraries: readLibraries(doc),
    modules: readModules(doc, resolve),
    warnings,
  };
}

export function parseModuleRef(text: string): ModuleRef | undefined {
  if (!text) {
    return undefined;
  }
  const [module, library] = text.split("::");
  return { module: module ?? text, library: library ?? "work" };
}

export function formatModuleRef(ref: ModuleRef): string {
  return `${ref.module}::${ref.library}`;
}

export function isConstraintKind(kind: string): kind is ConstraintKind {
  return (CONSTRAINT_KINDS as readonly string[]).includes(kind);
}

export function categorize(kind: string): FileCategory {
  if (kind === "hdl") {
    return "hdl";
  }
  if (kind === "tb_hdl") {
    return "stimulus";
  }
  if (isConstraintKind(kind)) {
    return "constraint";
  }
  if (kind === "actgen_cxf") {
    return "component";
  }
  if (kind.startsWith("syn_") || kind === "so" || kind === "prj" || kind === "log") {
    return "synthesis-output";
  }
  if (kind === "sim" || kind === "do") {
    return "simulation";
  }
  return "other";
}

function resolvePath(raw: string, projectDir: string, doc: PrjxDocument): { path: string; linked: boolean } {
  if (raw.startsWith(PROJECT_PREFIX)) {
    return { path: path.join(projectDir, raw.slice(PROJECT_PREFIX.length)), linked: false };
  }
  if (isAbsolute(raw)) {
    return { path: path.normalize(raw), linked: true };
  }
  // Relative paths appear in some lists (IOTabList, ModuleSubBlockList) and mean project-relative.
  // With a root location for linked files they could mean root-relative; that case is flagged as a warning.
  const root = doc.keys.get("RootLocationForLinkedFiles");
  if (doc.keys.get("UseRootLocationForLinkedFiles") === "TRUE" && root) {
    return { path: path.join(root, raw), linked: true };
  }
  return { path: path.join(projectDir, raw), linked: false };
}

function isAbsolute(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

type Resolver = (raw: string) => { path: string; linked: boolean };

function readFiles(doc: PrjxDocument, resolve: Resolver): ProjectFile[] {
  const fm = findList(doc, "FileManager");
  if (!fm) {
    return [];
  }
  return valueRecords(fm).map((rec) => {
    const { path: rawPath, kind } = splitPathKind(rec.value);
    const resolved = resolve(rawPath);
    const parents = (rec.attrs.get("PARENT") ?? []).map((p) => resolve(p).path);
    return {
      path: resolved.path,
      rawPath,
      kind,
      category: categorize(kind),
      origin: resolved.linked ? "linked" : "imported",
      state: rec.attrs.get("STATE")?.[0],
      readOnly: rec.attrs.get("IS_READONLY")?.[0] === "TRUE",
      parents,
      generated: parents.some((p) => p.endsWith(".cxf")),
    } satisfies ProjectFile;
  });
}

/**
 * A component is a `component/work/<name>/<name>.cxf` entry. Core definitions under
 * component/Actel/... are the IP catalog's files, not user components.
 */
function readComponents(files: ProjectFile[]): Component[] {
  const out: Component[] = [];
  for (const f of files) {
    if (f.kind !== "actgen_cxf" || f.origin !== "imported") {
      continue;
    }
    const m = /(?:^|\/)component\/work\/([^/]+)\/([^/]+)\.cxf$/.exec(f.rawPath);
    if (m && m[1] === m[2]) {
      out.push({ name: m[1]!, cxfPath: f.path });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function readAssociations(doc: PrjxDocument, resolve: Resolver): Map<string, ConstraintAssociations> {
  const out = new Map<string, ConstraintAssociations>();
  const info = findList(doc, "NewModulesInfo");
  if (!info) {
    return out;
  }
  for (const moduleList of childLists(info)) {
    let assoc: ConstraintAssociations | undefined;
    for (const sub of childLists(moduleList)) {
      const tool = ASSOCIATION_LISTS[sub.name];
      if (!tool) {
        continue;
      }
      assoc ??= { synthesis: [], placeAndRoute: [], timing: [] };
      assoc[tool] = valueRecords(sub).map((r) => resolve(splitPathKind(r.value).path).path);
    }
    if (assoc) {
      out.set(moduleList.name, assoc);
    }
  }
  return out;
}

/**
 * ModuleSubBlockList: `LIST "top::work","hdl/top.v","FALSE","FALSE"` followed by
 * `SUBBLOCK "PF_CCC_C0::work","component/...v",...` lines for each instance.
 */
function readModules(doc: PrjxDocument, resolve: Resolver): DesignModule[] {
  const list = findList(doc, "ModuleSubBlockList");
  if (!list) {
    return [];
  }
  return childLists(list)
    .filter((l) => l.args.length >= 2)
    .map((l) => ({
      ref: parseModuleRef(l.name)!,
      file: resolve(l.args[1]!).path,
      children: rawLines(l)
        .map((x) => /^SUBBLOCK\s+"([^"]+)"/.exec(x.text)?.[1])
        .filter((x): x is string => !!x),
    }));
}

function readLibraries(doc: PrjxDocument): string[] {
  const libs = findList(doc, "LIBRARIES");
  return libs ? rawLines(libs).map((l) => l.text.trim()) : [];
}

async function readIfExists(p: string): Promise<string | undefined> {
  try {
    return await fs.readFile(p, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw e;
  }
}

/** Associations for the active root, or empty lists when the project has none. */
export function activeAssociations(project: LiberoProject): ConstraintAssociations {
  const empty: ConstraintAssociations = { synthesis: [], placeAndRoute: [], timing: [] };
  if (!project.activeRoot) {
    return empty;
  }
  return project.associations.get(formatModuleRef(project.activeRoot)) ?? empty;
}

/** The tools a given constraint file is associated with for the active root. */
export function toolsForConstraint(project: LiberoProject, absPath: string): ConstraintTool[] {
  const assoc = activeAssociations(project);
  return (Object.keys(assoc) as ConstraintTool[]).filter((t) => assoc[t].includes(absPath));
}
