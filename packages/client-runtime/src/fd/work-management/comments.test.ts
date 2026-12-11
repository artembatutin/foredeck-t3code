import { describe, expect, it } from "@effect/vitest";

import {
  workCommentActions,
  workCommentsShown,
  workReplyDraft,
  workReplyQuote,
  workReplyQuoted,
} from "./comments.ts";

describe("workReplyQuote", () => {
  it("quotes the header and the first lines, leaving a line to write on", () => {
    expect(workReplyQuote({ body: "First.\n\nSecond.\nThird.\nFourth." }, "Ann wrote:")).toBe(
      "> Ann wrote:\n> First.\n> Second.\n> Third.\n> …\n\n",
    );
  });

  it("leaves out an earlier quote and Factory's closing reference", () => {
    expect(
      workReplyQuote(
        {
          body: "> Bob wrote:\n> Old\nPlanned. Factory delivery 0b9d7f8e-1c2a-4e5b-9a7d-3f6e8c1b2a40, update 2.",
        },
        "Factory wrote:",
      ),
    ).toBe("> Factory wrote:\n> Planned.\n\n");
  });
});

describe("workReplyDraft", () => {
  it("keeps what was typed and adds the quote after it", () => {
    expect(workReplyDraft("", "> Ann wrote:\n> Hi\n\n")).toBe("> Ann wrote:\n> Hi\n\n");
    expect(workReplyDraft("Also: \n", "> Ann wrote:\n> Hi\n\n")).toBe(
      "Also:\n\n> Ann wrote:\n> Hi\n\n",
    );
  });
});

describe("workCommentActions", () => {
  const can = { commentEdits: true, writable: true };

  it("offers Edit and Delete on the account's own comment only", () => {
    expect(workCommentActions({ mine: true }, can)).toEqual({ edit: "here", delete: true });
    expect(workCommentActions({}, can)).toEqual({ edit: null, delete: false });
    expect(workCommentActions({ mine: true }, { ...can, commentEdits: false })).toEqual({
      edit: null,
      delete: false,
    });
    expect(workCommentActions({ mine: true }, { ...can, writable: false })).toEqual({
      edit: null,
      delete: false,
    });
  });

  it("offers neither on a comment Work posted, and edits a partly shown one in the source", () => {
    expect(workCommentActions({ mine: true, postedByWork: true }, can)).toEqual({
      edit: null,
      delete: false,
    });
    expect(workCommentActions({ mine: true, partial: true }, can)).toEqual({
      edit: "source",
      delete: true,
    });
  });
});

describe("workCommentsShown", () => {
  it("puts older pages first and shows a comment in both once", () => {
    expect(
      workCommentsShown(
        [{ id: "a" }, { id: "b" }, { id: "b" }, { id: "c" }],
        [{ id: "c" }, { id: "d" }],
      ),
    ).toEqual([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]);
  });
});

describe("workReplyQuoted", () => {
  const ann = { author: { id: "ann", label: "Ann" }, body: "Login fails on Safari.\nSteps below." };
  const bob = { author: { id: "bob", label: "Bob" }, body: "Works for me." };

  it("finds the comment a reply quotes, and the words written under the quote", () => {
    const body = `${workReplyQuote(ann, "Ann wrote:")}Fixed in 2.1.`;
    expect(workReplyQuoted(body, [ann, bob])).toEqual({
      quoted: ann,
      quote: "> Ann wrote:\n> Login fails on Safari.\n> Steps below.",
      rest: "Fixed in 2.1.",
    });
  });

  it("matches a quote the tracker read back with joined lines and escapes", () => {
    const tricky = { author: { id: "ann", label: "Ann" }, body: "Use *bold* here.\nNext." };
    expect(
      workReplyQuoted("> Ann wrote: Use \\*bold\\* here. Next.\n\nOk.", [tricky])?.quoted,
    ).toBe(tricky);
  });

  it("leaves a quote of no earlier comment, or under another author's name, unmatched", () => {
    expect(workReplyQuoted("> Ann wrote:\n> Something else.\n\nOk.", [ann, bob])).toBeUndefined();
    expect(workReplyQuoted(`${workReplyQuote(ann, "Bob wrote:")}Ok.`, [ann])).toBeUndefined();
    expect(workReplyQuoted("Plain text.", [ann])).toBeUndefined();
  });
});
