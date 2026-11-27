import type { CodeQualityIssue } from "@t3tools/contracts/fd/code-quality";
import { describe, expect, it } from "vite-plus/test";

import type { NativeReviewDiffData } from "../../features/review/nativeReviewDiffAdapter";
import { withCodeQualityRows } from "./rows";

const issue = (key: string, line: number | null, overrides: Partial<CodeQualityIssue> = {}) =>
  ({
    key,
    ruleKey: "typescript:S1854",
    ruleName: "Unused assignments should be removed",
    message: `Remove ${key}.`,
    severity: "MAJOR",
    impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "MEDIUM" }],
    status: "open",
    line,
    endLine: line,
    url: "https://sonar.acme.test/project/issues",
    locations: [],
    ...overrides,
  }) satisfies CodeQualityIssue;

const data = {
  files: [{ id: "f1", path: "src/cart.ts" }],
  rows: [
    { kind: "file", id: "file:f1", fileId: "f1" },
    { kind: "line", id: "l11", fileId: "f1", change: "add", newLineNumber: 11 },
    { kind: "line", id: "d12", fileId: "f1", change: "delete", oldLineNumber: 12 },
    { kind: "line", id: "l12", fileId: "f1", change: "add", newLineNumber: 12 },
  ],
} as unknown as NativeReviewDiffData;

describe("withCodeQualityRows", () => {
  it("puts each open issue under its new-side line, or under the file when the diff lacks it", () => {
    const annotated = withCodeQualityRows(data, [
      {
        path: "src/cart.ts",
        issues: [
          issue("a", 12, { locations: [{ path: "src/price.ts", line: 4, message: "Source" }] }),
          issue("far", 80),
          issue("whole", null),
          issue("done", 11, { status: "accepted" }),
        ],
        coverage: [{ line: 11, state: "uncovered" }],
      },
      { path: "src/other.ts", issues: [issue("elsewhere", 1)], coverage: [] },
    ]);
    expect(annotated.rows.map((row) => row.id)).toEqual([
      "file:f1",
      "sonarqube:far",
      "sonarqube:whole",
      "l11",
      "d12",
      "l12",
      "sonarqube:a",
    ]);
    expect(annotated.rows.at(-1)).toMatchObject({
      kind: "comment",
      filePath: "src/cart.ts",
      commentRangeLabel: "12",
      commentText:
        "SonarQube · maintainability: medium\nUnused assignments should be removed\nRemove a.\n1. src/price.ts:4 Source",
    });
  });

  it("returns the diff itself when SonarQube has nothing for it", () => {
    expect(withCodeQualityRows(data, [])).toBe(data);
  });
});
