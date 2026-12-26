/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({ View: () => null }));
vi.mock("../../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));

import { mSource as m } from "gt-react-native";
import { defaultBranchBlockedNotice, statusSummary } from "./gitSheetComponents";

const readStatus = {
  isRepo: true,
  hasWorkingTreeChanges: false,
  aheadCount: 0,
  behindCount: 0,
};

describe("statusSummary", () => {
  it("says the status could not be read, with the reason, when the read failed", () => {
    const summary = statusSummary(null, m, "Repository is locked");
    expect(summary).toContain("Repository is locked");
    expect(summary).toContain("Could not read branch status");
    expect(summary).not.toContain("Loading branch status");
  });

  it("says the status is loading while it is still being read", () => {
    expect(statusSummary(null, m, null)).toBe("Loading branch status…");
    expect(statusSummary(null, m)).toBe("Loading branch status…");
  });

  it("shows a status that was read even with a stale error", () => {
    expect(statusSummary(readStatus, m, "Repository is locked")).toBe(statusSummary(readStatus, m));
    expect(statusSummary(readStatus, m, "Repository is locked")).not.toContain(
      "Repository is locked",
    );
  });
});

describe("defaultBranchBlockedNotice", () => {
  it("keeps today's offer of a new branch when one can be created", () => {
    expect(defaultBranchBlockedNotice(null, m)).toBeNull();
  });

  it("says the connection cannot change the thread's branch", () => {
    const notice = defaultBranchBlockedNotice("cannot-operate-thread", m);
    expect(notice).toBe(
      "You’re on the default branch. This connection cannot change the thread’s branch.",
    );
    expect(notice).not.toContain("You can create a new branch");
  });

  it("says the branch cannot change while a turn runs on several repositories", () => {
    const notice = defaultBranchBlockedNotice("turn-running", m);
    expect(notice).toBe(
      "You’re on the default branch. The branch cannot change while a turn is running.",
    );
    expect(notice).not.toContain("You can create a new branch");
  });
});
