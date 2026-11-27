import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { CLIENT_GUARDED_RPC_SCOPES } from "../../clientRpcPermissions.ts";
import {
  CODE_QUALITY_CLIENT_GUARDED_RPC_SCOPES,
  CODE_QUALITY_RPC_READ_SCOPES,
  CODE_QUALITY_WS_METHODS,
  CodeQualityConnection,
  CodeQualityConnectionSaveInput,
  CodeQualityConnectionState,
  CodeQualityConnectionTestResult,
} from "./index.ts";

const encodeState = Schema.encodeSync(CodeQualityConnectionState);

describe("code quality RPC scope maps", () => {
  it("cover every method exactly once", () => {
    const reads = Object.keys(CODE_QUALITY_RPC_READ_SCOPES);
    const writes = Object.keys(CODE_QUALITY_CLIENT_GUARDED_RPC_SCOPES);
    // The server spreads both into one table; a method in both would silently take the read
    // scope and downgrade a write.
    expect(reads.filter((method) => writes.includes(method))).toEqual([]);
    expect([...reads, ...writes].sort()).toEqual(Object.values(CODE_QUALITY_WS_METHODS).sort());
  });

  it("guards triage and the connection on the client, behind the scopes that change them", () => {
    expect(CLIENT_GUARDED_RPC_SCOPES[CODE_QUALITY_WS_METHODS.codeQualityIssuesTriage]).toBe(
      "source-control:write",
    );
    for (const method of [
      CODE_QUALITY_WS_METHODS.codeQualityConnectionSave,
      CODE_QUALITY_WS_METHODS.codeQualityConnectionRemove,
      CODE_QUALITY_WS_METHODS.codeQualityConnectionTest,
    ]) {
      expect(CLIENT_GUARDED_RPC_SCOPES[method]).toBe("settings:write");
    }
  });
});

describe("code quality connection schemas", () => {
  it("take a token in and have nowhere to send one back", () => {
    expect(Object.keys(CodeQualityConnectionSaveInput.fields)).toContain("apiToken");
    const outbound = [CodeQualityConnection, CodeQualityConnectionTestResult].flatMap((schema) =>
      Object.keys(schema.fields),
    );
    expect(outbound.filter((field) => /token|secret|password/iu.test(field))).toEqual([
      "hasToken",
      "token",
    ]);
    // `token` on a test result is a probe state, and a stray value on the wire is dropped.
    const encoded = encodeState({
      connection: {
        projectId: "p" as never,
        serverUrl: "https://sonar.acme.test",
        organization: null,
        projectKey: "acme_web",
        gateBlocksDelivery: true,
        hasToken: true,
        updatedAt: "2026-11-20T10:00:00.000Z",
        ...({ apiToken: "squ_leak" } as object),
      },
      detected: { projectKey: null, organization: null, serverUrl: null },
    });
    expect(JSON.stringify(encoded)).not.toContain("squ_leak");
  });
});
