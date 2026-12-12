import { createConnection, ProposedFeatures, TextDocuments } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { serverCapabilities } from "./capabilities";

export { serverCapabilities, SERVER_NAME } from "./capabilities";

/** Start the server on the process's stdio or IPC channel (chosen by the client). */
export function startServer(): void {
  const connection = createConnection(ProposedFeatures.all);
  const documents = new TextDocuments(TextDocument);

  connection.onInitialize(() => serverCapabilities("0.0.1"));

  documents.listen(connection);
  connection.listen();
}

if (require.main === module) {
  startServer();
}
