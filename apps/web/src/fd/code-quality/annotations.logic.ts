import { msg } from "gt-react";
import type { PullRequestComment } from "@t3tools/contracts";
import type {
  CodeQualityFileAnnotations,
  CodeQualityIssue,
  CodeQualityLineCoverage,
} from "@t3tools/contracts/fd/code-quality";

import { m, type MessageResolver } from "../../i18n/messages";
/** Consecutive changed lines tests miss in the same way, shown as one mark. */
export interface CoverageRun {
  readonly start: number;
  readonly end: number;
  readonly state: CodeQualityLineCoverage["state"];
}

/** What SonarQube says at one line of a file; line 0 is the file as a whole. */
export interface CodeQualityLineGroup {
  readonly line: number;
  readonly issues: ReadonlyArray<CodeQualityIssue>;
  readonly coverage: ReadonlyArray<CoverageRun>;
}

export const coverageRuns = (
  coverage: ReadonlyArray<CodeQualityLineCoverage>,
): ReadonlyArray<CoverageRun> => {
  const runs: Array<CoverageRun> = [];
  for (const { line, state } of coverage.toSorted((left, right) => left.line - right.line)) {
    const last = runs.at(-1);
    if (last !== undefined && last.state === state && last.end + 1 === line) {
      runs[runs.length - 1] = { ...last, end: line };
    } else {
      runs.push({ start: line, end: line, state });
    }
  }
  return runs;
};

export const coverageLabel = (
  { start, end, state }: CoverageRun,
  resolve: MessageResolver = m,
): string => {
  if (start === end) {
    return state === "uncovered"
      ? resolve(msg("Line {start} not covered by tests", { start }))
      : resolve(msg("Line {start} partly covered: some branches are not tested", { start }));
  }
  return state === "uncovered"
    ? resolve(msg("Lines {start}–{end} not covered by tests", { start, end }))
    : resolve(
        msg("Lines {start}–{end} partly covered: some branches are not tested", { start, end }),
      );
};

/**
 * A file's issues and coverage grouped by the line they are drawn under. SonarQube reports lines
 * of the pull request's head, the diff's new side. An issue on a line the diff does not show, or
 * on no line, is drawn at the top of the file; a coverage run is drawn under its last line the
 * diff shows and left out when it shows none.
 */
export const groupByLine = (
  file: CodeQualityFileAnnotations,
  isLineShown: (line: number) => boolean,
): ReadonlyArray<CodeQualityLineGroup> => {
  const groups = new Map<
    number,
    { issues: Array<CodeQualityIssue>; coverage: Array<CoverageRun> }
  >();
  const at = (line: number) => {
    const existing = groups.get(line);
    if (existing !== undefined) return existing;
    const created = { issues: [], coverage: [] };
    groups.set(line, created);
    return created;
  };
  for (const issue of file.issues) {
    const anchor = issue.endLine ?? issue.line;
    at(anchor !== null && isLineShown(anchor) ? anchor : 0).issues.push(issue);
  }
  for (const run of coverageRuns(file.coverage)) {
    let anchor = run.end;
    while (anchor >= run.start && !isLineShown(anchor)) anchor -= 1;
    if (anchor >= run.start) at(anchor).coverage.push(run);
  }
  return [...groups.entries()]
    .toSorted(([left], [right]) => left - right)
    .map(([line, group]) => ({ line, ...group }));
};

/** Changes whenever what a group draws does, so the viewer redraws only then. */
export const groupVersion = (group: CodeQualityLineGroup): string =>
  [
    group.line,
    ...group.issues.map(
      (issue) => `${issue.key}:${issue.status}:${issue.proposal?.proposedAt ?? ""}`,
    ),
    ...group.coverage.map((run) => `${run.start}-${run.end}:${run.state}`),
  ].join("|");

/** `MAINTAINABILITY` as SonarQube's interface words it. */
export const impactLabel = (impact: {
  readonly softwareQuality: string;
  readonly severity: string;
}): string => {
  const words = (value: string) => value.toLowerCase().replaceAll("_", " ");
  return `${words(impact.softwareQuality)}: ${words(impact.severity)}`;
};

/**
 * An issue as a finding the pull request panel already knows how to hand to a thread: a remark
 * by SonarQube on the issue's file, carrying the issue and its rule's guidance.
 */
export const codeQualityFinding = (
  issue: CodeQualityIssue,
  text: string,
): { readonly kind: "comment"; readonly comment: PullRequestComment } => ({
  kind: "comment",
  comment: {
    id: `sonarqube:${issue.key}`,
    kind: "review-comment",
    author: { login: "SonarQube", name: "SonarQube", avatarUrl: null, isBot: true },
    body: text,
    createdAt: new Date(0).toISOString(),
    url: issue.url,
    path: null,
    reviewState: null,
  },
});
