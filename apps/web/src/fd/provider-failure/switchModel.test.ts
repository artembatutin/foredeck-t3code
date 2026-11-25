import { describe, expect, it } from "vite-plus/test";

import { offersModelSwitch } from "./switchModel";

const failing = {
  composerMounted: true,
  pickerLocked: false,
  chosenInstanceId: null,
  failingInstanceId: "codex",
} as const;

describe("offersModelSwitch", () => {
  it.each([
    ["a thread still on the failing provider", failing, true],
    ["the failing provider chosen again by hand", { ...failing, chosenInstanceId: "codex" }, true],
    ["another provider already chosen", { ...failing, chosenInstanceId: "claude" }, false],
    ["a thread that cannot change provider", { ...failing, pickerLocked: true }, false],
    [
      "no composer, as on a provider subagent thread",
      { ...failing, composerMounted: false },
      false,
    ],
  ] as const)("%s", (_name, input, expected) => {
    expect(offersModelSwitch(input)).toBe(expected);
  });
});
