import { createConnection, ProposedFeatures, TextDocuments } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  CONSTRAINT_CONTEXT_NOTIFICATION,
  HDL_CHANGED_NOTIFICATION,
  HDL_CONTEXT_NOTIFICATION,
  HdlIndex,
  TCL_SCHEMA_NOTIFICATION,
  type ConstraintContext,
  type HdlContext,
  type TclSchemaParams,
} from "@libero/core";
import { serverCapabilities } from "./capabilities";
import { documentLanguage, hdlCompletions } from "./hdlCompletion";
import { TclDocuments } from "./tcl/tclDocuments";
import { constraintKind, ConstraintDocuments } from "./constraints";
import type { Diagnostic } from "vscode-languageserver";

export { serverCapabilities, SERVER_NAME } from "./capabilities";
export { documentLanguage, hdlCompletions, instantiationSite } from "./hdlCompletion";

/** Start the server on the process's stdio or IPC channel (chosen by the client). */
export function startServer(): void {
  const connection = createConnection(ProposedFeatures.all);
  const documents = new TextDocuments(TextDocument);
  const hdl = new HdlIndex();
  const tcl = new TclDocuments();

  const constraints = new ConstraintDocuments(
    hdl,
    (uri) => documents.get(uri),
    () => documents.all(),
  );

  /** URIs that last got constraint problems, so they can be cleared when fixed. */
  let constraintUris = new Set<string>();
  let pending: ReturnType<typeof setTimeout> | undefined;

  /**
   * Publishes Tcl problems for open documents and constraint problems for every PDC file checked
   * (open or not), merged per file. Constraint checks span files, so any edit re-checks them all.
   */
  const publishAll = async () => {
    const merged = new Map<string, Diagnostic[]>();
    for (const doc of documents.all()) {
      if (TclDocuments.isTcl(doc)) {
        merged.set(doc.uri, tcl.diagnostics(doc));
      }
    }
    const fromConstraints = await constraints.diagnostics();
    for (const [uri, list] of fromConstraints) {
      merged.set(uri, [...(merged.get(uri) ?? []), ...list]);
    }
    for (const uri of constraintUris) {
      if (!merged.has(uri)) {
        merged.set(uri, []);
      }
    }
    constraintUris = new Set(fromConstraints.keys());
    for (const [uri, diagnostics] of merged) {
      void connection.sendDiagnostics({ uri, diagnostics });
    }
  };
  const schedule = () => {
    clearTimeout(pending);
    pending = setTimeout(() => void publishAll(), 150);
  };
  const publish = (doc: TextDocument) => {
    if (constraintKind(doc)) {
      schedule();
    } else if (TclDocuments.isTcl(doc)) {
      void connection.sendDiagnostics({ uri: doc.uri, diagnostics: tcl.diagnostics(doc) });
    }
  };

  connection.onInitialize(() => serverCapabilities("0.0.1"));

  connection.onNotification(HDL_CONTEXT_NOTIFICATION, (context: HdlContext) => {
    hdl.setContext(context);
  });
  connection.onNotification(HDL_CHANGED_NOTIFICATION, (p: { file?: string }) => {
    hdl.invalidate(p?.file);
    // An HDL change can make the synthesized netlist stale.
    schedule();
  });
  connection.onNotification(TCL_SCHEMA_NOTIFICATION, (p: TclSchemaParams) => {
    tcl.setSchema(p.schema, p.projectDir);
    schedule();
  });
  connection.onNotification(CONSTRAINT_CONTEXT_NOTIFICATION, (c: ConstraintContext) => {
    constraints.setContext(c);
    schedule();
  });

  documents.onDidChangeContent((e) => publish(e.document));
  documents.onDidClose((e) => {
    if (constraintKind(e.document)) {
      // Project PDC files keep their problems (re-read from disk); others are cleared.
      void connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
      schedule();
    } else if (TclDocuments.isTcl(e.document)) {
      void connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
    }
  });

  connection.onCompletion(async ({ textDocument, position, context }) => {
    const doc = documents.get(textDocument.uri);
    if (!doc) {
      return [];
    }
    if (TclDocuments.isTcl(doc)) {
      if (constraintKind(doc)) {
        const before = doc.getText({ start: { line: 0, character: 0 }, end: position });
        const items = await constraints.completions(doc, before);
        if (items) {
          return items;
        }
      }
      return tcl.completions(doc, position);
    }
    const language = documentLanguage(doc.languageId, doc.uri);
    // `$` triggers Tcl variable completion only; in HDL it starts a system task, which slang completes.
    if (!language || context?.triggerCharacter === "$") {
      return [];
    }
    const lineText = doc.getText({ start: { line: position.line, character: 0 }, end: position });
    return hdlCompletions(hdl, language, lineText, position);
  });

  connection.onHover(({ textDocument, position }) => {
    const doc = documents.get(textDocument.uri);
    if (!doc || !TclDocuments.isTcl(doc)) {
      return undefined;
    }
    return constraints.hover(doc, doc.offsetAt(position)) ?? tcl.hover(doc, position);
  });

  documents.listen(connection);
  connection.listen();
}

if (require.main === module) {
  startServer();
}
