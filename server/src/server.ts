import { createConnection, ProposedFeatures, TextDocuments } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  HDL_CHANGED_NOTIFICATION,
  HDL_CONTEXT_NOTIFICATION,
  HdlIndex,
  TCL_SCHEMA_NOTIFICATION,
  type HdlContext,
  type TclSchemaParams,
} from "@libero/core";
import { serverCapabilities } from "./capabilities";
import { documentLanguage, hdlCompletions } from "./hdlCompletion";
import { TclDocuments } from "./tcl/tclDocuments";

export { serverCapabilities, SERVER_NAME } from "./capabilities";
export { documentLanguage, hdlCompletions, instantiationSite } from "./hdlCompletion";

/** Start the server on the process's stdio or IPC channel (chosen by the client). */
export function startServer(): void {
  const connection = createConnection(ProposedFeatures.all);
  const documents = new TextDocuments(TextDocument);
  const hdl = new HdlIndex();
  const tcl = new TclDocuments();

  const publish = (doc: TextDocument) => {
    if (TclDocuments.isTcl(doc)) {
      void connection.sendDiagnostics({ uri: doc.uri, diagnostics: tcl.diagnostics(doc) });
    }
  };

  connection.onInitialize(() => serverCapabilities("0.0.1"));

  connection.onNotification(HDL_CONTEXT_NOTIFICATION, (context: HdlContext) => {
    hdl.setContext(context);
  });
  connection.onNotification(HDL_CHANGED_NOTIFICATION, (p: { file?: string }) => {
    hdl.invalidate(p?.file);
  });
  connection.onNotification(TCL_SCHEMA_NOTIFICATION, (p: TclSchemaParams) => {
    tcl.setSchema(p.schema, p.projectDir);
    documents.all().forEach(publish);
  });

  documents.onDidChangeContent((e) => publish(e.document));
  documents.onDidClose((e) => {
    if (TclDocuments.isTcl(e.document)) {
      void connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
    }
  });

  connection.onCompletion(async ({ textDocument, position, context }) => {
    const doc = documents.get(textDocument.uri);
    if (!doc) {
      return [];
    }
    if (TclDocuments.isTcl(doc)) {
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
    return doc && TclDocuments.isTcl(doc) ? tcl.hover(doc, position) : undefined;
  });

  documents.listen(connection);
  connection.listen();
}

if (require.main === module) {
  startServer();
}
