import { describe, expect, it } from "@effect/vitest";

import { decodeFactoryReviewBlock } from "./reviewBlock.ts";

const acceptance = (criterion: number) => ({
  criterion,
  requirement: `Criterion ${criterion} holds.`,
  status: "verified",
  evidence: "The focused test passes.",
  paths: ["apps/web/src/fd/factory/reviewCard.test.ts"],
});

const review = {
  verdict: "changes-required",
  findings: [
    {
      id: "stale-label",
      severity: "high",
      required: true,
      file: "apps/web/src/fd/factory/FactoryReviewCard.tsx",
      line: 12,
      detail: "The label stays stale after a retry, so the owner sees the wrong verdict.",
    },
    {
      id: "whole-file",
      severity: "low",
      required: false,
      file: "README.md",
      line: null,
      detail: "Wording.",
    },
  ],
  acceptance: [acceptance(1), { ...acceptance(2), status: "failed" }],
  missing_evidence: ["No capture of the card in dark mode."],
};

const block = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

describe("decodeFactoryReviewBlock", () => {
  it("decodes a reviewer's fenced review", () => {
    expect(decodeFactoryReviewBlock(block(review))).toStrictEqual(review);
  });

  it("decodes an integrate review with more acceptance entries than a task review allows", () => {
    const integrate = {
      ...review,
      acceptance: Array.from({ length: 51 }, (_, index) => acceptance(index + 1)),
    };
    expect(decodeFactoryReviewBlock(block(integrate))?.acceptance).toHaveLength(51);
  });

  it.each([
    ["an extra key", { ...review, summary: "Looks fine." }],
    ["an extra finding key", { ...review, findings: [{ ...review.findings[0], extra: 1 }] }],
    ["a wrong acceptance status", { ...review, acceptance: [{ ...acceptance(1), status: "ok" }] }],
    ["plain JSON that is not a review", { name: "t3code", version: "1.0.0" }],
  ])("leaves %s as code", (_label, value) => {
    expect(decodeFactoryReviewBlock(block(value))).toBeNull();
  });

  it("leaves a cut-off block as code", () => {
    const text = block(review);
    expect(decodeFactoryReviewBlock(text.slice(0, text.length / 2))).toBeNull();
  });
});
