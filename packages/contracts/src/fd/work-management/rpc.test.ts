import { describe, expect, it } from "vite-plus/test";

import { AuthWorkReadScope, AuthWorkWriteScope } from "../../auth.ts";
import { WORK_CLIENT_GUARDED_RPC_SCOPES, WORK_RPC_READ_SCOPES, WORK_WS_METHODS } from "./index.ts";

describe("Work RPC scope maps", () => {
  it("cover every Work method exactly once", () => {
    const reads = Object.keys(WORK_RPC_READ_SCOPES);
    const writes = Object.keys(WORK_CLIENT_GUARDED_RPC_SCOPES);
    // The server spreads both into one table; a method in both would silently take the
    // read scope and downgrade a write.
    expect(reads.filter((method) => writes.includes(method))).toEqual([]);
    expect([...reads, ...writes].sort()).toEqual(Object.values(WORK_WS_METHODS).sort());
  });

  it("lets a read-only client read a source's workflow", () => {
    expect(WORK_RPC_READ_SCOPES[WORK_WS_METHODS.workSourcesWorkflow]).toBe(AuthWorkReadScope);
  });

  it("lets a read-only client read a source's open items", () => {
    expect(WORK_RPC_READ_SCOPES[WORK_WS_METHODS.workItemsOpen]).toBe(AuthWorkReadScope);
  });

  it("guards logging time, editing or deleting a log and setting an estimate as Work writes", () => {
    for (const method of [
      WORK_WS_METHODS.workItemsLogTime,
      WORK_WS_METHODS.workItemsDeleteTimeLog,
      WORK_WS_METHODS.workItemsUpdateTimeLog,
      WORK_WS_METHODS.workItemsSetEstimate,
    ]) {
      expect(WORK_CLIENT_GUARDED_RPC_SCOPES[method]).toBe(AuthWorkWriteScope);
    }
  });

  it("lets a read-only client read a source's versions and guards creating one as a Work write", () => {
    expect(WORK_RPC_READ_SCOPES[WORK_WS_METHODS.workSourcesVersions]).toBe(AuthWorkReadScope);
    expect(WORK_CLIENT_GUARDED_RPC_SCOPES[WORK_WS_METHODS.workSourcesCreateVersion]).toBe(
      AuthWorkWriteScope,
    );
  });

  it("reads older comments with Work read, and guards editing and deleting one as Work writes", () => {
    expect(WORK_RPC_READ_SCOPES[WORK_WS_METHODS.workItemsComments]).toBe(AuthWorkReadScope);
    for (const method of [
      WORK_WS_METHODS.workItemsEditComment,
      WORK_WS_METHODS.workItemsDeleteComment,
    ]) {
      expect(WORK_CLIENT_GUARDED_RPC_SCOPES[method]).toBe(AuthWorkWriteScope);
    }
  });

  it("lets a read-only client read a version's progress and guards changing one as a Work write", () => {
    expect(WORK_RPC_READ_SCOPES[WORK_WS_METHODS.workSourcesVersionProgress]).toBe(
      AuthWorkReadScope,
    );
    expect(WORK_CLIENT_GUARDED_RPC_SCOPES[WORK_WS_METHODS.workSourcesUpdateVersion]).toBe(
      AuthWorkWriteScope,
    );
  });
});
