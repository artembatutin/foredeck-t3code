import type { FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";
import { describe, expect, it } from "vite-plus/test";

import { renderOwnerAnswerPrompt, withOwnerAnswer } from "./ownerAnswer.ts";

const questions = ["Sentry or Bugsnag?", "May the privacy declarations change?"];
const answer = { questions, answer: "Sentry, and yes." };
const noAnswer = { questions, answer: null };
const receipt: FactoryVerifyReceipt = {
  version: 1,
  headSha: "a".repeat(40),
  tree: "c".repeat(40),
  startedAt: "2026-10-24T10:00:00.000Z",
  finishedAt: "2026-10-24T10:02:03.000Z",
  code: 0,
  timedOut: false,
  durationMs: 123_400,
  command: { executable: "vp", args: ["test", "run"] },
  settingsHash: "settings-1",
  platform: "darwin-arm64",
  logPath: "/t3/userdata/fd-factory/delivery-1/verify-1.log",
  outputHash: "output-1",
};
const claimsAnAnswer = [
  "The owner answered",
  "the owner answered",
  "has answered",
  "say so and why",
];

const expectNoClaimedAnswer = (text: string) => {
  expect(text).toContain("without a comment");
  for (const phrase of claimsAnAnswer) expect(text).not.toContain(phrase);
};

describe("renderOwnerAnswerPrompt", () => {
  it("gives the author the questions and the owner's answer, and lets it ask again", () => {
    const prompt = renderOwnerAnswerPrompt({ role: "author", answer });

    for (const question of questions) expect(prompt).toContain(`- ${question}`);
    expect(prompt).toContain("```text\nSentry, and yes.\n```");
    expect(prompt).toContain("call `factory_ask_owner` again");
  });

  it("has the reviewer judge the same verified commit again as the next round", () => {
    const prompt = renderOwnerAnswerPrompt({ role: "reviewer", answer, round: 3, receipt });

    expect(prompt.startsWith("Factory review round 3.")).toBe(true);
    expect(prompt).toContain("Sentry, and yes.");
    expect(prompt).toContain("judge the same commit again");
    expect(prompt).toContain(`- Commit: ${"a".repeat(40)} (tree ${"c".repeat(40)})`);
  });

  it("says the owner resumed without a comment when there is none", () => {
    const prompt = renderOwnerAnswerPrompt({
      role: "author",
      answer: { questions, answer: null },
    });

    expect(prompt).toContain("without a comment on the item");
  });

  it("does not tell the author the owner answered when they resumed without a comment", () => {
    for (const blank of [null, "  \n "]) {
      const prompt = renderOwnerAnswerPrompt({
        role: "author",
        answer: { questions, answer: blank },
      });

      expectNoClaimedAnswer(prompt);
      expect(prompt).not.toContain("decides it");
      expect(prompt).toContain("description may have changed");
      expect(prompt).toContain("Read the item again");
      expect(prompt).toContain("call `factory_ask_owner` again with what is left open");
      for (const question of questions) expect(prompt).toContain(`- ${question}`);
    }
  });

  it("has the reviewer judge the commit against the item as it now reads without a comment", () => {
    const prompt = renderOwnerAnswerPrompt({
      role: "reviewer",
      answer: noAnswer,
      round: 2,
      receipt,
    });

    expect(prompt.startsWith("Factory review round 2.")).toBe(true);
    expectNoClaimedAnswer(prompt);
    expect(prompt).not.toContain("in the light of the answer");
    expect(prompt).toContain("judge the same commit again against the item as it now reads");
    expect(prompt).toContain(
      "Keep `owner_decision` only on what is still the owner's to decide or supply.",
    );
    expect(prompt).toContain(`- Commit: ${"a".repeat(40)} (tree ${"c".repeat(40)})`);
  });

  it("keeps the author's turn for a given answer as it was", () => {
    expect(renderOwnerAnswerPrompt({ role: "author", answer })).toBe(
      [
        "The owner answered your questions. Go on with your task from where you stopped, as their answer decides it.",
        "Factory asked the owner:\n- Sentry or Bugsnag?\n- May the privacy declarations change?",
        "The owner's answer, from their comments on the item:\n```text\nSentry, and yes.\n```",
        "If the answer still leaves you unable to go on, call `factory_ask_owner` again with what is left open, and end your turn. Otherwise commit your work before you end your turn, as your task's rules say.",
      ].join("\n\n"),
    );
  });
});

describe("withOwnerAnswer", () => {
  it("leads a later turn with the standing answer and leaves it alone without one", () => {
    expect(withOwnerAnswer("Fix the build.", undefined)).toBe("Fix the build.");
    const led = withOwnerAnswer("Fix the build.", answer);
    expect(led).toContain("Sentry, and yes.");
    expect(led.endsWith("Fix the build.")).toBe(true);
  });

  it("keeps the lead for a given answer as it was", () => {
    expect(withOwnerAnswer("Fix the build.", answer)).toBe(
      [
        "This delivery waited on its owner, who has answered. Their decision applies to this turn.",
        "Factory asked the owner:\n- Sentry or Bugsnag?\n- May the privacy declarations change?",
        "The owner's answer, from their comments on the item:\n```text\nSentry, and yes.\n```",
        "Fix the build.",
      ].join("\n\n"),
    );
  });

  it("does not say the owner answered when they resumed without a comment", () => {
    const led = withOwnerAnswer("Fix the build.", noAnswer);

    expectNoClaimedAnswer(led);
    expect(led).not.toContain("Their decision applies");
    expect(led).toContain("Read the item again");
    expect(led.endsWith("Fix the build.")).toBe(true);
  });
});
