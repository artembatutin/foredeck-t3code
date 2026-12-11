import { describe, expect, it } from "@effect/vitest";

import { workInsertMention, workMentionQuery, workMentionsIn } from "./mentions.ts";

describe("workMentionQuery", () => {
  it("finds the @ being typed at the start of a line or after a space", () => {
    expect(workMentionQuery("@", 1)).toEqual({ start: 0, query: "" });
    expect(workMentionQuery("hi @Bo Ch", 9)).toEqual({ start: 3, query: "Bo Ch" });
    expect(workMentionQuery("a\n(@bo", 6)).toEqual({ start: 3, query: "bo" });
  });

  it("ignores an email address, a finished line and an @ followed by a space", () => {
    expect(workMentionQuery("me@acme", 7)).toBeNull();
    expect(workMentionQuery("@bo\nnext", 8)).toBeNull();
    expect(workMentionQuery("@ bo", 4)).toBeNull();
    expect(workMentionQuery("no mention", 10)).toBeNull();
  });
});

describe("workInsertMention", () => {
  it("replaces the typed @query with the person's name and puts the caret after it", () => {
    const bo = { id: "acc-bo", label: "Bo Chen" };
    expect(workInsertMention("hi @bo", 3, 6, bo)).toEqual({ text: "hi @Bo Chen ", caret: 12 });
    expect(workInsertMention("hi @bo, thanks", 3, 6, bo)).toEqual({
      text: "hi @Bo Chen, thanks",
      caret: 11,
    });
  });
});

describe("workMentionsIn", () => {
  it("keeps each person still named in the body once", () => {
    const bo = { id: "acc-bo", label: "Bo Chen" };
    const ann = { id: "acc-ann", label: "Ann" };
    expect(workMentionsIn("thanks @Bo Chen", [bo, ann, bo])).toEqual([bo]);
  });
});
