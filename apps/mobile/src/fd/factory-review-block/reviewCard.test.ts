import type { FactoryReview } from "@t3tools/contracts/fd/factory";
import { describe, expect, it } from "vite-plus/test";

import { factoryFindingLocation, factoryReviewFindingGroups, isLongReviewText } from "./reviewCard";

const finding = (id: string, severity: "high" | "medium" | "low") =>
  ({ id, severity, required: severity !== "low", file: "src/a.ts", line: 3, detail: id }) as const;

const review = (findings: FactoryReview["findings"]): FactoryReview =>
  ({
    verdict: "changes-required",
    findings,
    acceptance: [],
    missing_evidence: [],
  }) as unknown as FactoryReview;

describe("factoryReviewFindingGroups", () => {
  it("groups findings most severe first, keeping their order and leaving out empty severities", () => {
    const groups = factoryReviewFindingGroups(
      review([
        finding("l1", "low"),
        finding("h1", "high"),
        finding("l2", "low"),
        finding("h2", "high"),
      ]),
    );
    expect(
      groups.map((group) => [group.severity, group.findings.map((entry) => entry.id)]),
    ).toEqual([
      ["high", ["h1", "h2"]],
      ["low", ["l1", "l2"]],
    ]);
  });

  it("has no groups for a review without findings", () => {
    expect(factoryReviewFindingGroups(review([]))).toEqual([]);
  });
});

describe("isLongReviewText", () => {
  it("clamps text past 280 characters or 3 lines, as the web card does", () => {
    expect(isLongReviewText("x".repeat(280))).toBe(false);
    expect(isLongReviewText("x".repeat(281))).toBe(true);
    expect(isLongReviewText("a\nb\nc")).toBe(false);
    expect(isLongReviewText("a\nb\nc\nd")).toBe(true);
  });
});

describe("factoryFindingLocation", () => {
  it("shows file:line, or the file alone for a whole-file finding", () => {
    expect(factoryFindingLocation("src/a.ts", 12)).toBe("src/a.ts:12");
    expect(factoryFindingLocation("src/a.ts", null)).toBe("src/a.ts");
  });
});
