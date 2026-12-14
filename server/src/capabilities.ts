import { TextDocumentSyncKind, type InitializeResult } from "vscode-languageserver";

export const SERVER_NAME = "libero-language-server";

/**
 * Capabilities advertised to the client: document sync, completion and hover (HDL instantiations
 * from M4; Libero Tcl from M5; PDC and SDC in M6). Diagnostics are added as their milestones land.
 */
export function serverCapabilities(version: string): InitializeResult {
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: { resolveProvider: false, triggerCharacters: ["-", "{", "$"] },
      hoverProvider: true,
    },
    serverInfo: { name: SERVER_NAME, version },
  };
}
