import type { CompletionItem, Diagnostic, Hover, Position } from "vscode-languageserver";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { TclSchema } from "@libero/core";
import { uriToPath } from "./uri";
import { basicCompletions, basicHover } from "./builtins";
import { constraintKind } from "../constraints";
import {
  checkTcl,
  detectDialect,
  isGeneratedScript,
  pragmaDialect,
  tclCompletions,
  tclHover,
  type FileDialect,
} from "./tclService";

/** Tcl documents against the active project's schema. */
export class TclDocuments {
  private schema: TclSchema | undefined;
  private projectDir: string | undefined;

  /** Tcl scripts, and PDC and SDC constraint files (Tcl syntax). */
  static isTcl(doc: TextDocument): boolean {
    return (
      doc.languageId === "tcl" ||
      /\.tcl$/i.test(doc.uri.replace(/[?#].*$/, "")) ||
      constraintKind(doc) !== undefined
    );
  }

  setSchema(schema: TclSchema | undefined, projectDir: string | undefined): void {
    this.schema = schema;
    this.projectDir = projectDir;
  }

  /** The document's dialect; Libero's own generated scripts count as plain unless they carry a pragma. */
  dialectOf(doc: TextDocument): FileDialect {
    const text = doc.getText();
    const pragma = pragmaDialect(text);
    const kind = constraintKind(doc);
    const found: FileDialect =
      kind && !pragma ? { dialect: kind, source: "extension" } : detectDialect(text, this.schema);
    if (found.source !== "pragma" && isGeneratedScript(uriToPath(doc.uri), this.projectDir)) {
      return { dialect: undefined };
    }
    return found;
  }

  /**
   * With `assist`, a file with no evidence yet (a new script) gets the project commands, so completion
   * and hover work from the first word; problems are only reported once the dialect is known.
   */
  private commandsFor(doc: TextDocument, assist = false) {
    const found = this.dialectOf(doc);
    const source = found.source;
    const dialect = found.dialect ?? (assist && this.assistDefault(doc) ? "project" : undefined);
    // SDC files use SmartTime's commands (the SDC reference is in the SmartTime Tcl section).
    const commands = dialect
      ? (this.schema?.dialects[dialect] ?? (dialect === "sdc" ? this.schema?.dialects.smarttime : undefined))
      : undefined;
    return dialect && commands ? { dialect, source, commands } : undefined;
  }

  /** No dialect, but no `plain` pragma and not one of Libero's generated scripts. */
  private assistDefault(doc: TextDocument): boolean {
    return (
      pragmaDialect(doc.getText()) !== "plain" && !isGeneratedScript(uriToPath(doc.uri), this.projectDir)
    );
  }

  diagnostics(doc: TextDocument): Diagnostic[] {
    const d = this.commandsFor(doc);
    if (!d) {
      return [];
    }
    return checkTcl(doc, d.commands, d.dialect, {
      authoritative: d.dialect === "project" && Boolean(this.schema?.sources.dump),
      unknownCommands: d.source === "pragma",
      ignoreFlagCase: d.dialect === "pdc",
    });
  }

  /** Libero items for the file's dialect, then plain Tcl items (every Tcl file) not already offered. */
  completions(doc: TextDocument, position: Position): CompletionItem[] {
    const d = this.commandsFor(doc, true);
    const before = doc.getText({ start: { line: 0, character: 0 }, end: position });
    const toPosition = (o: number) => doc.positionAt(o);
    // After `$` only variables apply.
    const inVariable = /(?<!\\)\$\{?[\w:]*$/.test(before);
    const libero = d && !inVariable ? tclCompletions(before, d.commands, d.dialect, toPosition) : [];
    const seen = new Set(libero.map((i) => i.label));
    return [
      ...libero,
      ...basicCompletions(before, doc.getText(), toPosition).filter((i) => !seen.has(i.label)),
    ];
  }

  hover(doc: TextDocument, position: Position): Hover | undefined {
    const d = this.commandsFor(doc, true);
    const offset = doc.offsetAt(position);
    return (d && tclHover(doc, offset, d.commands, d.dialect)) || basicHover(doc, offset);
  }
}
