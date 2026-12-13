import { TextDocumentSyncKind, type InitializeResult } from "vscode-languageserver";

export const SERVER_NAME = "libero-language-server";

/**
 * Capabilities advertised to the client: document sync and completion (HDL instantiations from
 * M4; Tcl, PDC and SDC in M5–M6). Diagnostics are added as their milestones land.
 */
export function serverCapabilities(version: string): InitializeResult {
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: { resolveProvider: false },
    },
    serverInfo: { name: SERVER_NAME, version },
  };
}
