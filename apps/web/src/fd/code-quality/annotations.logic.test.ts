import type { CodeQualityIssue } from "@t3tools/contracts/fd/code-quality";
import { describe, expect, it } from "vite-plus/test";

import { coverageLabel, coverageRuns, groupByLine, groupVersion } from "./annotations.logic";

const issue = (key: string, line: number | null, endLine = line): CodeQualityIssue => ({
  key,
  ruleKey: "typescript:S1854",
  ruleName: "Unused assignments should be removed",
  message: "Remove this useless assignment.",
  severity: "MAJOR",
  impacts: [],
  status: "open",
  line,
  endLine,
  url: `https://sonar.acme.test/project/issues?open=${key}`,
  locations: [],
});

describe("coverageRuns", () => {
  it("joins consecutive lines missed the same way and words each run", () => {
    const runs = coverageRuns([
      { line: 14, state: "uncovered" },
      { line: 11, state: "uncovered" },
      { line: 12, state: "uncovered" },
      { line: 13, state: "partial" },
      { line: 20, state: "uncovered" },
    ]);
    expect(runs).toEqual([
      { start: 11, end: 12, state: "uncovered" },
      { start: 13, end: 13, state: "partial" },
      { start: 14, end: 14, state: "uncovered" },
      { start: 20, end: 20, state: "uncovered" },
    ]);
    expect(runs.slice(0, 2).map((run) => coverageLabel(run))).toEqual([
      "Lines 11–12 not covered by tests",
      "Line 13 partly covered: some branches are not tested",
    ]);
  });
});

describe("groupByLine", () => {
  const shown = (line: number) => line >= 10 && line <= 15;

  it("draws issues under their last line, and at the top when the diff does not show it", () => {
    const groups = groupByLine(
      {
        path: "src/cart.ts",
        issues: [issue("a", 12), issue("range", 10, 14), issue("file", null), issue("far", 80)],
        coverage: [
          { line: 14, state: "uncovered" },
          { line: 15, state: "uncovered" },
          { line: 16, state: "uncovered" },
          { line: 40, state: "uncovered" },
        ],
      },
      shown,
    );
    expect(groups.map((group) => [group.line, group.issues.map(({ key }) => key)])).toEqual([
      [0, ["file", "far"]],
      [12, ["a"]],
      [14, ["range"]],
      [15, []],
    ]);
    // The run 14–16 is drawn under 15, its last shown line; 40 is not in the diff at all.
    expect(groups.at(-1)?.coverage).toEqual([{ start: 14, end: 16, state: "uncovered" }]);
  });

  it("changes a group's version when an issue's status or proposal does", () => {
    const [before] = groupByLine({ path: "a", issues: [issue("a", 12)], coverage: [] }, shown);
    const [after] = groupByLine(
      { path: "a", issues: [{ ...issue("a", 12), status: "accepted" }], coverage: [] },
      shown,
    );
    expect(groupVersion(before!)).not.toBe(groupVersion(after!));
  });
});
