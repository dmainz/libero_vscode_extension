import { TextDocumentSyncKind, type InitializeResult } from "vscode-languageserver";

export const SERVER_NAME = "libero-language-server";

/**
 * Capabilities advertised to the client. M0 only syncs documents; completion (M4–M6)
 * and diagnostics (M5–M6) are added as their milestones land.
 */
export function serverCapabilities(version: string): InitializeResult {
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
    },
    serverInfo: { name: SERVER_NAME, version },
  };
}
