import { describe, expect, it } from "vite-plus/test";
import {
  resolveHiddenNavigationTabs,
  resolveNavigationTabOrder,
  resolveSelectedNavigationTab,
  visibleNavigationTabs,
} from "./navigation-tab-order";

describe("navigation tab order", () => {
  it("drops the removed Issues section from a saved order and saved hidden sections", () => {
    expect(resolveNavigationTabOrder(["usage", "home", "issues", "usage", null])).toEqual([
      "usage",
      "threads",
      "pullRequests",
    ]);
    expect(resolveHiddenNavigationTabs(["issues", "usage"])).toEqual(["usage"]);
    expect(visibleNavigationTabs(undefined, resolveHiddenNavigationTabs(["issues"]))).toEqual([
      "threads",
      "pullRequests",
      "usage",
    ]);
  });

  it("falls back when the selected section is hidden", () => {
    expect(resolveSelectedNavigationTab(undefined, ["threads"], "threads")).toBe("pullRequests");
    expect(resolveSelectedNavigationTab(undefined, ["threads"], "usage")).toBe("usage");
  });
});
