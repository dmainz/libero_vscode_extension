import { TextDocumentSyncKind } from "vscode-languageserver";
import { describe, expect, it } from "vitest";
import { serverCapabilities, SERVER_NAME } from "../src/capabilities";

describe("serverCapabilities", () => {
  it("advertises incremental sync and identifies the server", () => {
    const r = serverCapabilities("1.2.3");
    expect(r.capabilities.textDocumentSync).toBe(TextDocumentSyncKind.Incremental);
    expect(r.serverInfo).toEqual({ name: SERVER_NAME, version: "1.2.3" });
  });
});
