import { describe, expect, it } from "@effect/vitest";

import {
  workCommentActions,
  workCommentPreview,
  workCommentsShown,
  workCommentThreads,
  workReplyBody,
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

describe("workCommentPreview", () => {
  it("shows the first line of the comment's own, cut to about 80 characters", () => {
    expect(workCommentPreview("> Bob wrote:\n> Old\n\n  Fixed on Safari.  \nDetails.")).toBe(
      "Fixed on Safari.",
    );
    expect(workCommentPreview(`${"word ".repeat(30)}\nNext.`)).toBe(
      `${"word ".repeat(16).trimEnd()}…`,
    );
  });

  it("falls back to the quote when the comment is only a quote, and drops Factory's reference", () => {
    expect(workCommentPreview("> Only a quote")).toBe("> Only a quote");
    expect(
      workCommentPreview(
        "Planned. Factory delivery 0b9d7f8e-1c2a-4e5b-9a7d-3f6e8c1b2a40, update 2.",
      ),
    ).toBe("Planned.");
  });
});

describe("workReplyBody", () => {
  it("puts the quote once in front of what was typed", () => {
    const quote = "> Ann wrote:\n> Hi\n\n";
    expect(workReplyBody(quote, "Done.")).toBe("> Ann wrote:\n> Hi\n\nDone.");
    expect(workReplyBody(quote, "\n\nDone.\nTwo lines.")).toBe(
      "> Ann wrote:\n> Hi\n\nDone.\nTwo lines.",
    );
  });

  it("reads back as a reply to the quoted comment", () => {
    const ann = { body: "Login fails on Safari.", author: { id: "ann", label: "Ann" } };
    const body = workReplyBody(workReplyQuote(ann, "Ann wrote:"), "Fixed in 2.1.");
    expect(workReplyQuoted(body, [ann])).toMatchObject({ quoted: ann, rest: "Fixed in 2.1." });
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
      opening: "Ann wrote: Login fails on Safari.",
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

  it("still finds a reply whose quote was edited or quotes no earlier comment, by its header", () => {
    const trimmed = "> Ann wrote:\n> Over to @Bo\n\nOn it.";
    expect(workReplyQuoted(trimmed, [{ ...ann, body: "Over to @Bo Chen" }, bob])).toEqual({
      quoted: undefined,
      opening: "Ann wrote: Over to @Bo",
      quote: "> Ann wrote:\n> Over to @Bo",
      rest: "On it.",
    });
    expect(workReplyQuoted("> Ann a écrit :\n> Autre chose.\n\nOk.", [])?.opening).toBe(
      "Ann a écrit : Autre chose.",
    );
    expect(workReplyQuoted(`${workReplyQuote(ann, "Bob wrote:")}Ok.`, [ann])?.quoted).toBe(
      undefined,
    );
  });

  it("leaves a quote without a reply's header, or with nothing under it, unmatched", () => {
    expect(workReplyQuoted("> Something else.\n> More.\n\nOk.", [ann, bob])).toBeUndefined();
    expect(workReplyQuoted("> Note: Something else.\n\nOk.", [ann])).toBeUndefined();
    expect(workReplyQuoted("> Ann wrote:\n>\n\nOk.", [ann])).toBeUndefined();
    expect(workReplyQuoted("Plain text.", [ann])).toBeUndefined();
  });
});

describe("workCommentThreads", () => {
  const said = (id: string, label: string, body: string) => ({
    id,
    author: { id: label, label },
    body,
  });
  const shape = (comments: ReadonlyArray<ReturnType<typeof said>>) =>
    workCommentThreads(comments).map(({ root, replies }) => [root.id, ...replies.map((c) => c.id)]);

  it("puts a quoting reply, and a reply to that reply, under the first comment", () => {
    expect(
      shape([
        said("a", "Ann", "First."),
        said("b", "Bob", "Apart."),
        said("c", "Bob", "> Ann wrote:\n> First.\n\nWhy?"),
        said("d", "Ann", "> Bob wrote:\n> Why?\n\nBecause."),
      ]),
    ).toEqual([["a", "c", "d"], ["b"]]);
  });

  it("makes a reply to the first of two comments a thread of two, and the other a single", () => {
    expect(
      shape([
        said("a", "Ann", "First."),
        said("b", "Bob", "Apart."),
        said("c", "Bob", "> Ann wrote:\n> First.\n\nWhy?"),
      ]),
    ).toEqual([["a", "c"], ["b"]]);
  });

  it("leaves a reply whose answered comment is not loaded at the top level, until it is", () => {
    const reply = said("c", "Bob", "> Ann wrote:\n> First.\n\nWhy?");
    expect(shape([said("b", "Bob", "Apart."), reply])).toEqual([["b"], ["c"]]);
    expect(shape([said("a", "Ann", "First."), said("b", "Bob", "Apart."), reply])).toEqual([
      ["a", "c"],
      ["b"],
    ]);
  });

  it("takes an opening mention as a reply to that person's latest comment, and no other mention", () => {
    expect(
      shape([
        said("a", "Ann", "First."),
        said("b", "Ann", "Second."),
        said("c", "Bob", "@Ann Which one?"),
        said("d", "Bob", "Asking @Ann again."),
        said("e", "Bob", "@Annabel hello"),
        said("f", "Ann", "@Ann note to self"),
      ]),
    ).toEqual([["a"], ["b", "c"], ["d"], ["e"], ["f"]]);
  });
});
