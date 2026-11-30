import type {
  CodeQualityFileAnnotations,
  CodeQualityIssue,
  CodeQualityIssueStatus,
  CodeQualityLineCoverage,
  CodeQualityProposal,
} from "@t3tools/contracts/fd/code-quality";

import { boundedSonarMessage } from "./errors.ts";
import type { SonarServer } from "./sonar/SonarApi.ts";
import type { AnalysisScope, SonarIssuePage } from "./sonar/SonarClient.ts";
import type { IssueJson } from "./sonar/sonarJson.ts";
import { issueUrl } from "./gate.ts";

/** How many steps of a multi-location issue an annotation carries. */
const LOCATION_LIMIT = 20;

/** SonarQube's `issueStatus`, or the older `status` and `resolution` pair it replaced. */
export const issueStatusOf = (issue: IssueJson): CodeQualityIssueStatus => {
  const status = (issue.issueStatus ?? issue.resolution ?? issue.status ?? "").toUpperCase();
  if (status === "ACCEPTED" || status === "WONTFIX") return "accepted";
  if (status === "FALSE_POSITIVE" || status === "FALSE-POSITIVE") return "false_positive";
  if (status === "FIXED") return "fixed";
  return "open";
};

const positive = (line: number | undefined): number | null =>
  line !== undefined && Number.isInteger(line) && line >= 1 ? line : null;

export interface MappedIssue extends CodeQualityIssue {
  /** From the analysis base directory, which this feature takes to be the repository root. */
  readonly path: string | null;
}

/** Every issue with its file's path, line and the other places SonarQube says it runs through. */
export const mapIssues = (input: {
  readonly page: SonarIssuePage;
  readonly server: SonarServer;
  readonly projectKey: string;
  readonly scope: AnalysisScope;
}): ReadonlyArray<MappedIssue> =>
  input.page.issues.map((issue) => {
    const line = positive(issue.line) ?? positive(issue.textRange?.startLine);
    return {
      key: issue.key,
      path: input.page.paths.get(issue.component) ?? null,
      ruleKey: issue.rule,
      ruleName: boundedSonarMessage(input.page.ruleNames.get(issue.rule) ?? issue.rule),
      message: boundedSonarMessage(issue.message ?? ""),
      severity: issue.severity ?? null,
      impacts: (issue.impacts ?? []).map(({ softwareQuality, severity }) => ({
        softwareQuality,
        severity,
      })),
      status: issueStatusOf(issue),
      line,
      endLine: line === null ? null : (positive(issue.textRange?.endLine) ?? line),
      url: issueUrl(input.server, input.projectKey, input.scope, issue.key),
      locations: (issue.flows ?? [])
        .flatMap((flow) => flow.locations ?? [])
        .slice(0, LOCATION_LIMIT)
        .map((location) => ({
          path:
            location.component === undefined
              ? null
              : (input.page.paths.get(location.component) ?? null),
          line: positive(location.textRange?.startLine),
          message: boundedSonarMessage(location.msg ?? ""),
        })),
    };
  });

/** Annotations for exactly the files asked for; nothing about any other file is returned. */
export const annotationsFor = (input: {
  readonly paths: ReadonlyArray<string>;
  readonly issues: ReadonlyArray<MappedIssue>;
  readonly coverage: ReadonlyMap<string, ReadonlyArray<CodeQualityLineCoverage>>;
  readonly proposals: ReadonlyMap<string, CodeQualityProposal>;
}): ReadonlyArray<CodeQualityFileAnnotations> => {
  const byPath = new Map<string, Array<CodeQualityIssue>>();
  for (const { path, ...issue } of input.issues) {
    if (path === null) continue;
    const proposal = issue.status === "open" ? input.proposals.get(issue.key) : undefined;
    const listed = byPath.get(path) ?? [];
    listed.push(proposal === undefined ? issue : { ...issue, proposal });
    byPath.set(path, listed);
  }
  return [...new Set(input.paths)].flatMap((path) => {
    const issues = byPath.get(path) ?? [];
    const coverage = input.coverage.get(path) ?? [];
    return issues.length === 0 && coverage.length === 0 ? [] : [{ path, issues, coverage }];
  });
};
