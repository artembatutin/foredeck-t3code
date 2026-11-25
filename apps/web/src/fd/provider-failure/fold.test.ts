import { describe, expect, it } from "vite-plus/test";

import { threadErrorFoldsIntoProviderStatus } from "./fold";

const failed = {
  providerStatus: { status: "error" },
  threadError: "Failed to open provider session.",
  threadErrorClass: "provider_error",
  threadErrorCode: null,
} as const;

describe("threadErrorFoldsIntoProviderStatus", () => {
  it.each([
    ["a provider failure while the provider is down", failed, true],
    [
      "a failure with no class, such as a local send error",
      { ...failed, threadErrorClass: null },
      false,
    ],
    ["a usage limit", { ...failed, threadErrorClass: "usage_limit" }, false],
    ["a failure with its own code", { ...failed, threadErrorCode: "some_code" }, false],
    ["a provider that only warns", { ...failed, providerStatus: { status: "warning" } }, false],
    ["no visible provider status", { ...failed, providerStatus: null }, false],
    ["no thread error", { ...failed, threadError: null }, false],
  ] as const)("%s", (_name, input, expected) => {
    expect(threadErrorFoldsIntoProviderStatus(input)).toBe(expected);
  });
});
