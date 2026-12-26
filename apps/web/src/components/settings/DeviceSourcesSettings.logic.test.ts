import { expect, it } from "vite-plus/test";

import { sourceProblemLine } from "./DeviceSourcesSettings.logic";

const failed = {
  tone: "error",
  label: "Can't connect",
  detail: "Permission denied (publickey)",
} as const;

it("keeps the label and offers the detail for an error on one of several environments", () => {
  expect(sourceProblemLine(failed, true)).toEqual({
    text: "Can't connect",
    details: "Permission denied (publickey)",
  });
});

it("shows an error's detail as the line on a single environment, without Details", () => {
  expect(sourceProblemLine(failed, false)).toEqual({
    text: "Permission denied (publickey)",
    details: undefined,
  });
});

it("offers no Details for an error without a detail", () => {
  const bare = { tone: "error", label: "Failed" } as const;
  expect(sourceProblemLine(bare, true)).toEqual({ text: "Failed", details: undefined });
  expect(sourceProblemLine(bare, false)).toEqual({ text: "Failed", details: undefined });
});

it("keeps the label and offers the detail for a warning", () => {
  const warning = {
    tone: "warning",
    label: "iOS list may be incomplete",
    detail: "xcrun timed out",
  } as const;
  for (const several of [true, false]) {
    expect(sourceProblemLine(warning, several)).toEqual({
      text: "iOS list may be incomplete",
      details: "xcrun timed out",
    });
  }
});
