import { describe, expect, it } from "@effect/vitest";

import {
  workInsertMention,
  workMentionMarkdown,
  workMentionQuery,
  workMentionsIn,
  workPeopleRanked,
} from "./mentions.ts";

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

  it("leaves out a person named only inside a quote", () => {
    const bo = { id: "acc-bo", label: "Bo Chen" };
    const ann = { id: "acc-ann", label: "Ann" };
    expect(workMentionsIn("> Cy wrote:\n> Over to @Bo Chen\n\nOn it, @Ann", [bo, ann])).toEqual([
      ann,
    ]);
  });
});

describe("workPeopleRanked", () => {
  it("puts people whose name starts with the query first, keeping the source's order", () => {
    const mart = { id: "mart", label: "Mart Artman" };
    const arthur = { id: "arthur", label: "Arthur Lee" };
    const bart = { id: "bart", label: "Bart Art" };
    const art = { id: "art", label: "art Vos" };
    expect(workPeopleRanked([mart, arthur, bart, art], " Art")).toEqual([arthur, art, mart, bart]);
    expect(workPeopleRanked([mart, arthur], "")).toEqual([mart, arthur]);
  });
});

describe("workMentionMarkdown", () => {
  const href = (index: number) => `mention:${index}`;
  const bo = { id: "acc-bo", label: "Bo Chen" };
  const boy = { id: "acc-boy", label: "Bo" };

  it("links each mentioned name, the longest label first, outside code", () => {
    expect(workMentionMarkdown("Ask @Bo Chen and @Bo, not `@Bo`", [boy, bo], href)).toBe(
      "Ask [@Bo Chen](mention:1) and [@Bo](mention:0), not `@Bo`",
    );
    expect(workMentionMarkdown("```\n@Bo\n```\n@Bo", [boy], href)).toBe(
      "```\n@Bo\n```\n[@Bo](mention:0)",
    );
  });

  it("leaves typed text, a longer word and an email address as they are", () => {
    expect(workMentionMarkdown("Ask @Bo Chen", [], href)).toBe("Ask @Bo Chen");
    expect(workMentionMarkdown("@Bob and me@Bo", [boy], href)).toBe("@Bob and me@Bo");
  });

  it("escapes Markdown in a name", () => {
    expect(workMentionMarkdown("@a_b [x]", [{ id: "x", label: "a_b [x]" }], href)).toBe(
      "[@a\\_b \\[x\\]](mention:0)",
    );
  });
});
