import { createConnection, ProposedFeatures, TextDocuments } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { HDL_CHANGED_NOTIFICATION, HDL_CONTEXT_NOTIFICATION, HdlIndex, type HdlContext } from "@libero/core";
import { serverCapabilities } from "./capabilities";
import { documentLanguage, hdlCompletions } from "./hdlCompletion";

export { serverCapabilities, SERVER_NAME } from "./capabilities";
export { documentLanguage, hdlCompletions, instantiationSite } from "./hdlCompletion";

/** Start the server on the process's stdio or IPC channel (chosen by the client). */
export function startServer(): void {
  const connection = createConnection(ProposedFeatures.all);
  const documents = new TextDocuments(TextDocument);
  const hdl = new HdlIndex();

  connection.onInitialize(() => serverCapabilities("0.0.1"));

  connection.onNotification(HDL_CONTEXT_NOTIFICATION, (context: HdlContext) => {
    hdl.setContext(context);
  });
  connection.onNotification(HDL_CHANGED_NOTIFICATION, (p: { file?: string }) => {
    hdl.invalidate(p?.file);
  });

  connection.onCompletion(async ({ textDocument, position }) => {
    const doc = documents.get(textDocument.uri);
    if (!doc) {
      return [];
    }
    const language = documentLanguage(doc.languageId, doc.uri);
    if (!language) {
      return [];
    }
    const lineText = doc.getText({ start: { line: position.line, character: 0 }, end: position });
    return hdlCompletions(hdl, language, lineText, position);
  });

  documents.listen(connection);
  connection.listen();
}

if (require.main === module) {
  startServer();
}
