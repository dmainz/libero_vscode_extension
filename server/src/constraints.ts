import { promises as fs } from "node:fs";
import {
  CompletionItemKind,
  type CompletionList,
  DiagnosticSeverity,
  MarkupKind,
  type CompletionItem,
  type Diagnostic,
  type Hover,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  allCommands,
  checkConstraints,
  checkDirections,
  checkSdcNetlistObjects,
  DIRECTIONS_FOR,
  PDC_DIRECTIONS,
  moduleAt,
  NETLIST_QUERIES,
  netlistNames,
  netlistStatus,
  parseVerilogNetlist,
  drivesPin,
  literalValue,
  readPdc,
  sdcClockPorts,
  tokenize,
  userIoPins,
  type ConstraintContext,
  type ConstraintIssue,
  type DevicePin,
  type HdlIndex,
  type HdlPort,
  type Netlist,
  type NetlistNames,
  type NetlistStatus,
  type PdcModel,
  type TclWord,
} from "@libero/core";
import { siteAt } from "./tcl/tclService";
import { uriToPath } from "./tcl/uri";

/** PDC and SDC files: by language id or extension. */
export function constraintKind(doc: { uri: string; languageId: string }): "pdc" | "sdc" | undefined {
  if (doc.languageId === "pdc" || doc.languageId === "sdc") {
    return doc.languageId;
  }
  const m = /\.(pdc|sdc)$/i.exec(doc.uri.replace(/[?#].*$/, ""));
  return m ? (m[1]!.toLowerCase() as "pdc" | "sdc") : undefined;
}

const fileUri = (p: string) =>
  "file://" + (p.startsWith("/") ? "" : "/") + p.split(/[\\/]/).map(encodeURIComponent).join("/");

const samePath = (a: string, b: string) => a.replace(/\\/g, "/") === b.replace(/\\/g, "/");

/** Bit names of a port: `data[3:0]` → data[3] … data[0]; other types → the name alone. */
export function portBits(p: HdlPort): string[] {
  const m =
    /\[\s*(\d+)\s*:\s*(\d+)\s*\]/.exec(p.type) ?? /\(\s*(\d+)\s+(?:downto|to)\s+(\d+)\s*\)/i.exec(p.type);
  if (!m) {
    return [p.name];
  }
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (Math.abs(a - b) > 255) {
    return [p.name];
  }
  const out: string[] = [];
  for (let i = a; a >= b ? i >= b : i <= b; i += a >= b ? -1 : 1) {
    out.push(`${p.name}[${i}]`);
  }
  return out;
}

/**
 * Device-aware PDC and SDC editing (plan M6): validation across the project's PDC files, and
 * completion of ports, pins, I/O standards and banks from the design and the device database.
 */
/** The synthesized netlist as last read, kept while the file's date is unchanged. */
interface NetlistState {
  status: NetlistStatus;
  netlist: Netlist;
  names: NetlistNames;
}

/** Most netlist completions sent at once; past it the list is marked incomplete and narrowed. */
const MAX_NETLIST_ITEMS = 2000;

export class ConstraintDocuments {
  private context: ConstraintContext = { pdcFiles: [], sdcFiles: [] };
  private netlistCache: NetlistState | undefined;

  constructor(
    private readonly hdl: HdlIndex,
    /** Open documents by URI. */
    private readonly openDoc: (uri: string) => TextDocument | undefined,
    private readonly openDocs: () => TextDocument[],
  ) {}

  setContext(c: ConstraintContext): void {
    this.context = c;
  }

  get projectPdcFiles(): readonly string[] {
    return this.context.pdcFiles;
  }

  /** A file's text: the open editor's, else the disk's. */
  private async textOf(file: string): Promise<string | undefined> {
    const open = this.openDocs().find((d) => samePath(uriToPath(d.uri), file));
    if (open) {
      return open.getText();
    }
    try {
      return await fs.readFile(file, "utf8");
    } catch {
      return undefined;
    }
  }

  /** The project's PDC files plus open PDC files outside it. */
  private async pdcModels(): Promise<PdcModel[]> {
    const files = new Set(this.context.pdcFiles);
    for (const d of this.openDocs()) {
      if (constraintKind(d) === "pdc") {
        files.add(uriToPath(d.uri));
      }
    }
    const out: PdcModel[] = [];
    for (const f of files) {
      const t = await this.textOf(f);
      if (t !== undefined) {
        out.push(readPdc(f, t));
      }
    }
    return out;
  }

  private async clockPorts(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const files = new Set(this.context.sdcFiles);
    for (const d of this.openDocs()) {
      if (constraintKind(d) === "sdc") {
        files.add(uriToPath(d.uri));
      }
    }
    for (const f of files) {
      const t = await this.textOf(f);
      for (const p of t ? sdcClockPorts(t) : []) {
        if (!out.has(p)) {
          out.set(p, f);
        }
      }
    }
    return out;
  }

  /**
   * Constraint problems per file (URI → diagnostics), for every PDC file checked: the project's
   * and the open ones. Empty when there is no device database yet.
   */
  async diagnostics(): Promise<Map<string, Diagnostic[]>> {
    const models = await this.pdcModels();
    const out = new Map<string, Diagnostic[]>();
    for (const m of models) {
      out.set(this.uriFor(m.file), []);
    }
    const issues: ConstraintIssue[] = await this.sdcIssues(out);
    const db = this.context.device;
    if (!db) {
      // -DIRECTION needs only the root module.
      issues.push(...checkDirections(models, await this.portDirections(), this.context.top?.name));
      return this.toDiagnostics(out, issues);
    }
    issues.push(
      ...checkConstraints({
        pdc: models,
        db,
        ioStdKinds: this.context.ioStdKinds,
        clockPorts: await this.clockPorts(),
        portDirections: await this.portDirections(),
        top: this.context.top?.name,
      }),
    );
    return this.toDiagnostics(out, issues);
  }

  private async toDiagnostics(
    out: Map<string, Diagnostic[]>,
    issues: ConstraintIssue[],
  ): Promise<Map<string, Diagnostic[]>> {
    const docs = new Map<string, TextDocument>();
    for (const i of issues) {
      const uri = this.uriFor(i.file);
      let doc = docs.get(uri);
      if (!doc) {
        doc = this.openDoc(uri) ?? TextDocument.create(uri, "pdc", 0, (await this.textOf(i.file)) ?? "");
        docs.set(uri, doc);
      }
      out.set(uri, [...(out.get(uri) ?? []), toDiagnostic(doc, i)]);
    }
    return out;
  }

  /**
   * The synthesized netlist with its date against the HDL: re-read when the file changes.
   * Undefined when the project has none (not synthesized, or no root module).
   */
  async netlist(): Promise<NetlistState | undefined> {
    const n = this.context.netlist;
    const top = this.context.top?.name;
    if (!n || !top) {
      return undefined;
    }
    const status = await netlistStatus(n.file, n.hdlFiles);
    if (!status) {
      this.netlistCache = undefined;
      return undefined;
    }
    const c = this.netlistCache;
    if (c && c.status.file === status.file && c.status.mtimeMs === status.mtimeMs && c.names.top === top) {
      c.status = status;
      return c;
    }
    try {
      const netlist = parseVerilogNetlist(await fs.readFile(n.file, "utf8"));
      this.netlistCache = { status, netlist, names: netlistNames(netlist, top) };
    } catch {
      this.netlistCache = undefined;
    }
    return this.netlistCache;
  }

  /** Whether an SDC file's names are the synthesized netlist's (not a synthesis-only file). */
  private usesNetlist(file: string): boolean {
    return !(this.context.synthesisOnlySdc ?? []).some((f) => samePath(f, file));
  }

  /**
   * get_cells, get_pins and get_nets patterns that match nothing, in the project's SDC files and
   * open SDC documents. Only against an up-to-date netlist: names change with every synthesis.
   */
  private async sdcIssues(out: Map<string, Diagnostic[]>): Promise<ConstraintIssue[]> {
    const files = new Set(this.context.sdcFiles);
    for (const d of this.openDocs()) {
      if (constraintKind(d) === "sdc") {
        files.add(uriToPath(d.uri));
      }
    }
    const nl = await this.netlist();
    const issues: ConstraintIssue[] = [];
    for (const f of files) {
      const t = await this.textOf(f);
      if (t === undefined) {
        continue;
      }
      out.set(this.uriFor(f), out.get(this.uriFor(f)) ?? []);
      if (nl && !nl.status.stale && this.usesNetlist(f)) {
        issues.push(...checkSdcNetlistObjects(f, t, nl.names));
      }
    }
    return issues;
  }

  /** The URI the client knows a file by (an open document's), else a file: URI. */
  private uriFor(file: string): string {
    return this.openDocs().find((d) => samePath(uriToPath(d.uri), file))?.uri ?? fileUri(file);
  }

  /** Top-level ports of the root module, as PDC and SDC name them (bus bits expanded). */
  async topPorts(): Promise<Array<{ name: string; port: HdlPort }>> {
    const top = this.context.top;
    const m = top ? await this.hdl.moduleNamed(top.name, top.files) : undefined;
    return (m?.ports ?? []).flatMap((p) => portBits(p).map((name) => ({ name, port: p })));
  }

  /** Root-module port directions, by bit name and by bus name. */
  async portDirections(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const p of await this.topPorts()) {
      out.set(p.name, p.port.direction);
      out.set(p.port.name, p.port.direction);
    }
    return out;
  }

  /** Completions in a PDC or SDC document, or undefined to leave the position to the Tcl help. */
  async completions(
    doc: TextDocument,
    before: string,
  ): Promise<CompletionItem[] | CompletionList | undefined> {
    const kind = constraintKind(doc);
    const site = siteAt(before);
    const cmd = site.cmd;
    if (!kind || !cmd || site.wordIndex === 0) {
      return undefined;
    }
    const name = literalValue(cmd.words[0]!);
    const prev = cmd.words[site.wordIndex - 1];
    const prevFlag =
      prev && prev.kind === "bare" ? /^-([A-Za-z_]\w*)$/.exec(literalValue(prev) ?? "")?.[1] : undefined;
    const cur = site.current;
    const opener = cur && (cur.kind === "braced" || cur.kind === "quoted") ? 1 : 0;
    const start = cur ? cur.start + opener : before.length;
    const range = { start: doc.positionAt(start), end: doc.positionAt(before.length) };
    const items = (
      values: Array<{ label: string; detail?: string; doc?: string; sort?: string }>,
      k: CompletionItemKind,
    ) =>
      values.map((v, i) => ({
        label: v.label,
        kind: k,
        detail: v.detail,
        ...(v.doc ? { documentation: { kind: MarkupKind.Markdown, value: v.doc } } : {}),
        sortText: v.sort ?? String(i).padStart(5, "0"),
        textEdit: { range, newText: v.label },
      }));
    const db = this.context.device;

    if (kind === "pdc" && name === "set_io" && prevFlag) {
      const flag = prevFlag.toLowerCase();
      if (flag === "port_name") {
        // Placed ports only: Libero's generated top.pdc names every port with -DIRECTION and no pin.
        const used = new Set(
          (await this.pdcModels()).flatMap((m) => m.io.filter((a) => a.pin).map((a) => a.port.value)),
        );
        const ports = (await this.topPorts()).filter((p) => !used.has(p.name));
        return items(
          ports.map((p) => ({
            label: p.name,
            detail: `${p.port.direction} port of ${this.context.top!.name}`,
          })),
          CompletionItemKind.Field,
        );
      }
      if (flag === "pin_name" && db) {
        const models = await this.pdcModels();
        const used = new Set(
          models.flatMap((m) => m.io.map((a) => a.pin?.value.toUpperCase()).filter(Boolean)),
        );
        const free = userIoPins(db).filter((p) => !used.has(p.pin.toUpperCase()));
        return items(
          free.sort(comparePins).map((p) => ({ label: p.pin, detail: pinDetail(p), doc: pinDoc(p) })),
          CompletionItemKind.Value,
        );
      }
      if (flag === "direction") {
        // The values Libero writes; those the root module's port can have first.
        const i = cmd.words.findIndex((w) => /^-port_name$/i.test(literalValue(w) ?? ""));
        const port = i >= 0 && cmd.words[i + 1] ? literalValue(cmd.words[i + 1]!)?.trim() : undefined;
        const hdl = port
          ? ((await this.portDirections()).get(port) ??
            (await this.portDirections()).get(port.replace(/\[.*$/, "")))
          : undefined;
        const fits = hdl ? (DIRECTIONS_FOR[hdl.toLowerCase()] ?? []) : [];
        const order = [...fits, ...PDC_DIRECTIONS.filter((d) => !fits.includes(d))];
        return items(
          order.map((d) => ({
            label: d,
            detail: fits.includes(d) ? `${port} is an ${hdl} of ${this.context.top!.name}` : undefined,
          })),
          CompletionItemKind.EnumMember,
        );
      }
      if ((flag === "io_std" || flag === "iostd") && db) {
        return items(
          (await this.ioStdChoices(doc, cmd.words)).map((s) => ({ label: s })),
          CompletionItemKind.EnumMember,
        );
      }
    }
    if (kind === "pdc" && name === "set_iobank" && prevFlag && db) {
      const flag = prevFlag.toLowerCase();
      if (flag === "bank_name") {
        return items(
          db.banks.map((b) => ({ label: b.name, detail: `${b.type}, ${b.pins.length} pins` })),
          CompletionItemKind.Value,
        );
      }
      if (flag === "vcci") {
        return items(
          Object.keys(db.ioStandardsByVcci).map((v) => ({
            label: v.replace(/v$/i, ""),
            detail: `${v} bank voltage`,
          })),
          CompletionItemKind.Value,
        );
      }
    }
    // SDC object queries: `[get_ports {` → the top-level ports.
    if (name === "get_ports" && !(cur && /^-/.test(cur.text)) && !prevFlag) {
      return items(
        (await this.topPorts()).map((p) => ({ label: p.name, detail: `${p.port.direction} port` })),
        CompletionItemKind.Field,
      );
    }
    const query = name ? NETLIST_QUERIES[name] : undefined;
    if (query && !(cur && /^-/.test(cur.text)) && prevFlag !== "of_objects" && prevFlag !== "filter") {
      return this.netlistCompletions(doc, before, cur, query);
    }
    if (name === "get_clocks" && !prevFlag) {
      return items(
        [...(await this.clockNames())].map((c) => ({ label: c, detail: "clock" })),
        CompletionItemKind.Value,
      );
    }
    return undefined;
  }

  /**
   * Netlist names for get_cells, get_pins and get_nets, one hierarchy level at a time: the typed
   * path up to its last `/` picks the level; instances that lead further end
   * in `/` and reopen the list.
   */
  private async netlistCompletions(
    doc: TextDocument,
    before: string,
    cur: TclWord | undefined,
    kind: "cells" | "pins" | "nets",
  ): Promise<CompletionItem[] | CompletionList | undefined> {
    const nl = await this.netlist();
    if (!nl || !this.usesNetlist(uriToPath(doc.uri))) {
      return undefined;
    }
    const inGroup = cur && (cur.kind === "braced" || cur.kind === "quoted");
    const wordStart = cur ? cur.start + (inGroup ? 1 : 0) : before.length;
    // Inside `{a b c` only the last pattern is being typed.
    const typed = before.slice(wordStart);
    const fragStart = wordStart + typed.search(/\S*$/);
    const frag = before.slice(fragStart);
    const cut = frag.lastIndexOf("/");
    const prefix = cut >= 0 ? frag.slice(0, cut + 1) : "";
    const path = frag.slice(0, Math.max(cut, 0)).split("/").filter(Boolean);
    const leaf = frag.slice(cut + 1).toLowerCase();
    const range = { start: doc.positionAt(fragStart), end: doc.positionAt(before.length) };
    const stale = nl.status.stale ? " (netlist older than the HDL: re-run synthesis)" : "";
    const values: Array<{ label: string; detail: string; k: CompletionItemKind; more?: boolean }> = [];

    const level = moduleAt(nl.netlist, nl.names.top, path);
    for (const inst of level?.instances ?? []) {
      const child = nl.netlist.get(inst.cell);
      if (kind === "cells" && !child) {
        values.push({ label: prefix + inst.name, detail: inst.cell, k: CompletionItemKind.Class });
      }
      if (child || kind === "pins") {
        values.push({
          label: `${prefix}${inst.name}/`,
          detail: child ? `${inst.cell} (hierarchy)` : `${inst.cell} pins`,
          k: CompletionItemKind.Module,
          more: true,
        });
      }
    }
    if (kind === "nets") {
      for (const n of level?.nets ?? []) {
        values.push({ label: prefix + n, detail: "net", k: CompletionItemKind.Variable });
      }
    }
    if (kind === "pins" && path.length > 0) {
      // The typed path ends at an instance: its pins.
      const parent = moduleAt(nl.netlist, nl.names.top, path.slice(0, -1));
      const inst = parent?.instances.find((x) => x.name === path[path.length - 1]);
      // Only primitives have pins in Libero's flat timing view.
      const prim = inst && !nl.netlist.get(inst.cell) ? inst : undefined;
      for (const p of prim?.pins ?? []) {
        values.push({ label: prefix + p, detail: `pin of ${prim!.cell}`, k: CompletionItemKind.Field });
      }
    }
    const matching = values.filter((v) => v.label.slice(prefix.length).toLowerCase().includes(leaf));
    const shown = matching.slice(0, MAX_NETLIST_ITEMS);
    const items: CompletionItem[] = shown.map((v, i) => ({
      label: v.label,
      kind: v.k,
      detail: v.detail + stale,
      sortText: String(i).padStart(6, "0"),
      filterText: v.label,
      // A bare word would read `[...]` as a command: brace names with brackets there.
      textEdit: { range, newText: !inGroup && /[[\]]/.test(v.label) ? `{${v.label}}` : v.label },
      ...(v.more ? { command: { title: "Next level", command: "editor.action.triggerSuggest" } } : {}),
    }));
    return matching.length > shown.length ? { isIncomplete: true, items } : items;
  }

  /** Clock names from `create_clock -name` in the SDC files (and open SDC documents). */
  private async clockNames(): Promise<Set<string>> {
    const out = new Set<string>();
    const files = new Set(this.context.sdcFiles);
    for (const d of this.openDocs()) {
      if (constraintKind(d) === "sdc") {
        files.add(uriToPath(d.uri));
      }
    }
    for (const f of files) {
      const t = await this.textOf(f);
      for (const c of t ? allCommands(tokenize(t)) : []) {
        const w = c.words;
        if (
          (w[0] && literalValue(w[0])) !== "create_clock" &&
          (w[0] && literalValue(w[0])) !== "create_generated_clock"
        ) {
          continue;
        }
        const i = w.findIndex((x) => literalValue(x) === "-name");
        const v = i > 0 && w[i + 1] ? literalValue(w[i + 1]!) : undefined;
        if (v) {
          out.add(v.trim());
        }
      }
    }
    return out;
  }

  /**
   * Standards for a set_io command: the pin's bank type, single-ended only on an N pin; for a port
   * that drives its pin (output, inout), only those at the bank's voltage (set_iobank, or what the
   * other driving ports in the bank need). Inputs may use other voltages (spike notes).
   */
  private async ioStdChoices(doc: TextDocument, words: TclWord[]): Promise<string[]> {
    const db = this.context.device!;
    const pinIdx = words.findIndex((w) => /^-pin_name$/i.test(literalValue(w) ?? ""));
    const pinName = pinIdx >= 0 && words[pinIdx + 1] ? literalValue(words[pinIdx + 1]!)?.trim() : undefined;
    const pin = pinName ? db.pins.find((p) => p.pin.toUpperCase() === pinName.toUpperCase()) : undefined;
    const bank = pin?.bank ? db.banks.find((b) => b.name === pin.bank) : undefined;
    if (!bank) {
      return [...new Set(db.banks.flatMap((b) => b.ioStandards))].sort();
    }
    let list = bank.ioStandards;
    const models = await this.pdcModels();
    const directions = await this.portDirections();
    const flag = (re: RegExp) => {
      const i = words.findIndex((w) => re.test(literalValue(w) ?? ""));
      return i >= 0 && words[i + 1] ? literalValue(words[i + 1]!)?.trim() : undefined;
    };
    const port = flag(/^-port_name$/i) ?? "";
    const drives = drivesPin(
      {
        file: "",
        line: 0,
        port: { value: port, start: 0, end: 0 },
        direction: flag(/^-direction$/i)?.toLowerCase(),
        command: { start: 0, end: 0 },
      },
      directions,
    );
    const here = uriToPath(doc.uri);
    const setting = models
      .flatMap((m) => m.banks)
      .find((b) => b.bank.value.toUpperCase() === bank.name.toUpperCase() && b.vcci);
    let volts: string[] | undefined;
    if (!drives) {
      // An input: any voltage.
    } else if (setting?.vcci) {
      const want = Number.parseFloat(setting.vcci.value);
      volts = Object.keys(db.ioStandardsByVcci).filter((k) => Math.abs(Number.parseFloat(k) - want) < 1e-6);
    } else {
      for (const a of models.flatMap((m) => m.io)) {
        const p = a.pin && db.pins.find((x) => x.pin.toUpperCase() === a.pin!.value.toUpperCase());
        if (
          !p ||
          p.bank !== bank.name ||
          !a.ioStd ||
          !drivesPin(a, directions) ||
          (samePath(a.file, here) && p === pin)
        ) {
          continue;
        }
        const v = Object.entries(db.ioStandardsByVcci)
          .filter(([, l]) => l.includes(a.ioStd!.value.toUpperCase()))
          .map(([k]) => k);
        if (v.length) {
          volts = volts ? volts.filter((k) => v.includes(k)) : v;
        }
      }
    }
    if (volts && volts.length) {
      const ok = new Set(volts.flatMap((k) => db.ioStandardsByVcci[k] ?? []));
      list = list.filter((s) => ok.has(s));
    }
    const kinds = this.context.ioStdKinds;
    if (kinds && pin?.polarity === "N") {
      list = list.filter((s) => kinds[s]?.single !== false);
    }
    return list;
  }

  /** Hover on a pin name after -pin_name: its function, bank, pair and clock roles. */
  hover(doc: TextDocument, offset: number): Hover | undefined {
    const db = this.context.device;
    if (constraintKind(doc) !== "pdc" || !db) {
      return undefined;
    }
    for (const c of allCommands(tokenize(doc.getText()))) {
      const w = c.words;
      for (let i = 1; i + 1 < w.length; i++) {
        const v = w[i + 1]!;
        if (!/^-pin_name$/i.test(literalValue(w[i]!) ?? "") || offset < v.start || offset > v.end) {
          continue;
        }
        const name = literalValue(v)?.trim();
        const pin = name && db.pins.find((p) => p.pin.toUpperCase() === name.toUpperCase());
        if (!pin) {
          return undefined;
        }
        return {
          range: { start: doc.positionAt(v.start), end: doc.positionAt(v.end) },
          contents: {
            kind: MarkupKind.Markdown,
            value: `**${pin.pin}** — ${pinDetail(pin)}\n\n${pinDoc(pin)}`,
          },
        };
      }
    }
    return undefined;
  }
}

function comparePins(a: DevicePin, b: DevicePin): number {
  const k = (p: DevicePin) => /^([A-Z]+)(\d+)$/i.exec(p.pin);
  const ka = k(a);
  const kb = k(b);
  if (ka && kb) {
    return ka[1]!.length - kb[1]!.length || ka[1]!.localeCompare(kb[1]!) || Number(ka[2]) - Number(kb[2]);
  }
  return a.pin.localeCompare(b.pin);
}

function pinDetail(p: DevicePin): string {
  return `${p.bank ?? "no bank"} ${p.ioType ?? ""}${p.clockRoles.length ? ", clock input" : ""}`.trim();
}

function pinDoc(p: DevicePin): string {
  const lines = [`Function: \`${p.function}\``];
  if (p.pair) {
    lines.push(`Differential pair ${p.pair}, ${p.polarity} side`);
  }
  if (p.clockRoles.length) {
    lines.push(`Clock roles: ${p.clockRoles.join(", ")}`);
  }
  return lines.join("  \n");
}

function toDiagnostic(doc: TextDocument, i: ConstraintIssue): Diagnostic {
  return {
    range: { start: doc.positionAt(i.start), end: doc.positionAt(i.end) },
    severity: i.severity === "error" ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
    source: i.rule === "netlist-object-not-found" ? "libero netlist" : "libero device",
    code: i.rule,
    message: i.message,
  };
}
