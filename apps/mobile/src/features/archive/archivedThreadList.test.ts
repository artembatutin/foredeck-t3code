import { describe, expect, it } from "vite-plus/test";

import { archivedThreadListEmptyState } from "./archivedThreadList";

describe("archivedThreadListEmptyState", () => {
  it("shows the loading line while the first load runs", () => {
    expect(archivedThreadListEmptyState({ isLoading: true, error: null, isFiltered: false })).toBe(
      "loading",
    );
  });

  it("says nothing is archived once a load finds no rows", () => {
    expect(archivedThreadListEmptyState({ isLoading: false, error: null, isFiltered: false })).toBe(
      "none-archived",
    );
  });

  it("says nothing matches when a filter hides every row", () => {
    expect(archivedThreadListEmptyState({ isLoading: false, error: null, isFiltered: true })).toBe(
      "none-matching",
    );
  });

  it("claims nothing about the archive when it failed to load", () => {
    for (const isLoading of [false, true]) {
      for (const isFiltered of [false, true]) {
        expect(
          archivedThreadListEmptyState({ isLoading, error: "Environment offline", isFiltered }),
        ).toBeNull();
      }
    }
  });
});
