import { expect, it } from "vite-plus/test";

import { discussionBodyState } from "./PullRequestDiscussionScreen.logic";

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
