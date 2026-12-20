import { expect, it } from "vite-plus/test";

import {
  type DiscussionBodyState,
  discussionBodyState,
  discussionErrorLine,
} from "./PullRequestDiscussionScreen.logic";

it("reports a failed read without a discussion as failed, not gone", () => {
  expect(discussionBodyState({ pending: false, error: "Host timed out", hasThread: false })).toBe(
    "failed",
  );
});

it("reports a finished read without the discussion and without an error as gone", () => {
  expect(discussionBodyState({ pending: false, error: null, hasThread: false })).toBe("gone");
});

it("keeps a shown discussion when a later read failed", () => {
  expect(discussionBodyState({ pending: false, error: "Host timed out", hasThread: true })).toBe(
    "discussion",
  );
});

it("shows loading while a read without a discussion is pending", () => {
  expect(discussionBodyState({ pending: true, error: null, hasThread: false })).toBe("loading");
});

it("shows no error line while a failed discussion is read again", () => {
  expect(
    discussionErrorLine({ bodyState: "loading", actionError: null, readError: "Host timed out" }),
  ).toBeNull();
});

it("keeps a later read's error under a shown discussion", () => {
  expect(
    discussionErrorLine({
      bodyState: "discussion",
      actionError: null,
      readError: "Host timed out",
    }),
  ).toBe("Host timed out");
});

it("leaves a failed read's error to the failed body", () => {
  expect(
    discussionErrorLine({ bodyState: "failed", actionError: null, readError: "Host timed out" }),
  ).toBeNull();
});

it("shows an action error in every body state", () => {
  const states: readonly DiscussionBodyState[] = ["discussion", "loading", "failed", "gone"];
  for (const bodyState of states) {
    expect(
      discussionErrorLine({ bodyState, actionError: "Reply failed", readError: "Host timed out" }),
    ).toBe("Reply failed");
    expect(discussionErrorLine({ bodyState, actionError: "Reply failed", readError: null })).toBe(
      "Reply failed",
    );
  }
});
