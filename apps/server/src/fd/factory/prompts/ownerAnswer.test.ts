import type { FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";
import { describe, expect, it } from "vite-plus/test";

import { renderOwnerAnswerPrompt, withOwnerAnswer } from "./ownerAnswer.ts";

const questions = ["Sentry or Bugsnag?", "May the privacy declarations change?"];
const answer = { questions, answer: "Sentry, and yes." };

describe("renderOwnerAnswerPrompt", () => {
  it("gives the author the questions and the owner's answer, and lets it ask again", () => {
    const prompt = renderOwnerAnswerPrompt({ role: "author", answer });

    for (const question of questions) expect(prompt).toContain(`- ${question}`);
    expect(prompt).toContain("```text\nSentry, and yes.\n```");
    expect(prompt).toContain("call `factory_ask_owner` again");
  });

  it("has the reviewer judge the same verified commit again as the next round", () => {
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
});

describe("withOwnerAnswer", () => {
  it("leads a later turn with the standing answer and leaves it alone without one", () => {
    expect(withOwnerAnswer("Fix the build.", undefined)).toBe("Fix the build.");
    const led = withOwnerAnswer("Fix the build.", answer);
    expect(led).toContain("Sentry, and yes.");
    expect(led.endsWith("Fix the build.")).toBe(true);
  });
});
