import { expect, it } from "vite-plus/test";

import { threadLinkEmptyState, threadLinkMatcher } from "./ThreadLinkPicker.logic";

it.each([
  ["cafe", "Café planning", undefined],
  ["café", "Café planning", undefined],
  ["ışık", "Işık planı", "tr-TR"],
  ["ΒΑΣ", "ΒΑΣΗ", undefined],
])("matches %s against %s", (query, text, locale) => {
  expect(threadLinkMatcher(query, locale)(text)).toBe(true);
});

it.each([false, true])("answers searching with no rows while pending (failed %s)", (failed) => {
  expect(threadLinkEmptyState(0, true, failed)).toBe("searching");
});

it("answers failed with no rows when the search failed", () => {
  expect(threadLinkEmptyState(0, false, true)).toBe("failed");
});

it("answers none with no rows when the search settled", () => {
  expect(threadLinkEmptyState(0, false, false)).toBe("none");
});

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])("answers no empty state with a row (pending %s, failed %s)", (isPending, failed) => {
  expect(threadLinkEmptyState(1, isPending, failed)).toBeNull();
});
