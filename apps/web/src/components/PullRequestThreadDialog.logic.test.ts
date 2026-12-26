import { describe, expect, it } from "vite-plus/test";
import { mSource as m } from "gt-react";
import { resolveWorktreeUnavailableReason } from "./PullRequestThreadDialog.logic";

describe("resolveWorktreeUnavailableReason", () => {
  const resolve = m;

  it("keeps the caller's reason when the session cannot operate threads", () => {
    expect(
      resolveWorktreeUnavailableReason({
        callerReason: "Worktrees need a single repository.",
        canOperateThread: false,
        resolve,
      }),
    ).toBe("Worktrees need a single repository.");
  });

  it("says the connection cannot change threads when no reason was given", () => {
    expect(
      resolveWorktreeUnavailableReason({
        callerReason: undefined,
        canOperateThread: false,
        resolve,
      }),
    ).toBe("This connection cannot change threads.");
  });

  it("gives no reason when the session can operate threads", () => {
    expect(
      resolveWorktreeUnavailableReason({
        callerReason: undefined,
        canOperateThread: true,
        resolve,
      }),
    ).toBeNull();
  });
});
