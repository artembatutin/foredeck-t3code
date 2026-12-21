import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({ View: () => null }));
vi.mock("../../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));

import { m } from "../../../i18n/messages";
import { statusSummary } from "./gitSheetComponents";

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
