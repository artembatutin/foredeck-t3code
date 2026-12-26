import { describe, expect, it } from "vite-plus/test";

import { factoryFindingSeverity, factoryFindingsInOrder } from "./findingSeverity.ts";

describe("factoryFindingSeverity", () => {
  it.each([
    ["a required low finding", { severity: "low", required: true }, "blocking"],
    ["an optional high finding", { severity: "high", required: false }, "blocking"],
    ["an optional medium finding", { severity: "medium", required: false }, "should-fix"],
    ["an optional low finding", { severity: "low", required: false }, "nit"],
    [
      "an optional low finding that blocked the commit",
      { severity: "low", required: false, blocking: true },
      "blocking",
    ],
    [
      "an optional medium finding that did not block",
      { severity: "medium", required: false, blocking: false },
      "should-fix",
    ],
  ] as const)("shows %s as %s", (_name, finding, expected) => {
    expect(factoryFindingSeverity(finding)).toBe(expected);
  });
});

describe("factoryFindingsInOrder", () => {
  it("puts Blocking, then Should fix, then Nit, keeping the reviewer's order in each", () => {
    const findings = [
      { id: "nit", severity: "low", required: false },
      { id: "should-fix", severity: "medium", required: false },
      { id: "required-low", severity: "low", required: true },
      { id: "high", severity: "high", required: false },
    ] as const;
    expect(factoryFindingsInOrder(findings).map((finding) => finding.id)).toEqual([
      "required-low",
      "high",
      "should-fix",
      "nit",
    ]);
  });
});
