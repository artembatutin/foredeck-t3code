import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_NAVIGATION_TAB_CAPACITY,
  enabledNavigationTabs,
  NAVIGATION_TAB_ORDER,
  overflowNavigationTabs,
  resolveHiddenNavigationTabs,
  resolveNavigationTabOrder,
  toggleNavigationTabVisibility,
  visibleNavigationTabs,
} from "./navigationTabs.ts";

describe("navigationTabs", () => {
  it("shows Chats, PRs and Usage in the bar by default", () => {
    expect(resolveNavigationTabOrder(undefined)).toEqual(NAVIGATION_TAB_ORDER);
    expect(visibleNavigationTabs(undefined, undefined, DEFAULT_NAVIGATION_TAB_CAPACITY)).toEqual([
      "threads",
      "pullRequests",
      "usage",
    ]);
    expect(overflowNavigationTabs(undefined, undefined, DEFAULT_NAVIGATION_TAB_CAPACITY)).toEqual(
      [],
    );
  });

  it("completes partial or unknown saved orders without duplicates", () => {
    // "issues" was a tab in older preferences.
    expect(resolveNavigationTabOrder(["usage", "issues", "threads", "usage"])).toEqual([
      "usage",
      "threads",
      "pullRequests",
    ]);
  });

  it("toggles visibility and promotes overflow tabs into the bar", () => {
    const hidden = toggleNavigationTabVisibility([], "threads");
    expect(resolveHiddenNavigationTabs(hidden)).toEqual(["threads"]);
    expect(enabledNavigationTabs(NAVIGATION_TAB_ORDER, hidden)).toEqual(["pullRequests", "usage"]);
    expect(overflowNavigationTabs(NAVIGATION_TAB_ORDER, [], 2)).toEqual(["usage"]);
    expect(visibleNavigationTabs(NAVIGATION_TAB_ORDER, hidden, 2)).toEqual([
      "pullRequests",
      "usage",
    ]);
    expect(overflowNavigationTabs(NAVIGATION_TAB_ORDER, hidden, 2)).toEqual([]);
    expect(toggleNavigationTabVisibility(hidden, "threads")).toEqual([]);
  });
});
