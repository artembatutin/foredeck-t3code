import * as Schema from "effect/Schema";

import { IsoDateTime, PositiveInt, ProjectId, TrimmedNonEmptyString } from "../../baseSchemas.ts";

/**
 * SonarQube on pull requests: one connection per project, the quality gate as a check, new-code
 * issues and coverage as diff annotations, and issue triage. The token is write-only: no schema
 * here that travels to a client carries it.
 */

const bounded = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const Path = Schema.String.check(Schema.isBetweenLength(1, 4096));
const IssueKey = Schema.String.check(Schema.isBetweenLength(1, 256));

/** Where a project's analysis lives. `organization` is set for SonarQube Cloud only. */
export const CodeQualityConnection = Schema.Struct({
  projectId: ProjectId,
  serverUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  organization: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  projectKey: TrimmedNonEmptyString.check(Schema.isMaxLength(400)),
  /** Whether a failing quality gate counts as a failing check. On unless the owner turns it off. */
  gateBlocksDelivery: Schema.Boolean,
  /** Whether a token is stored for `serverUrl`; projects on one server share it. */
  hasToken: Schema.Boolean,
  updatedAt: IsoDateTime,
});
export type CodeQualityConnection = typeof CodeQualityConnection.Type;

export const CodeQualityProjectInput = Schema.Struct({ projectId: ProjectId });
export type CodeQualityProjectInput = typeof CodeQualityProjectInput.Type;

export const CodeQualityConnectionState = Schema.Struct({
  connection: Schema.NullOr(CodeQualityConnection),
  /** `sonar-project.properties` in the project's checkout, for filling the form. */
  detected: Schema.Struct({
    projectKey: Schema.NullOr(Schema.String),
    organization: Schema.NullOr(Schema.String),
    serverUrl: Schema.NullOr(Schema.String),
  }),
});
export type CodeQualityConnectionState = typeof CodeQualityConnectionState.Type;

const connectionFields = {
  projectId: ProjectId,
  serverUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  organization: Schema.optionalKey(Schema.NullOr(bounded(256))),
  /** Absent reads `sonar.projectKey` from the checkout. */
  projectKey: Schema.optionalKey(Schema.NullOr(bounded(400))),
  /** Write-only: stored on the server, never returned. Absent keeps the server's stored token. */
  apiToken: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
};

export const CodeQualityConnectionSaveInput = Schema.Struct({
  ...connectionFields,
  gateBlocksDelivery: Schema.optionalKey(Schema.Boolean),
});
export type CodeQualityConnectionSaveInput = typeof CodeQualityConnectionSaveInput.Type;

/** Checked as entered, without saving anything. */
export const CodeQualityConnectionTestInput = Schema.Struct({
  ...connectionFields,
  /** Also check the permission the triage actions need. */
  triage: Schema.optionalKey(Schema.Boolean),
});
export type CodeQualityConnectionTestInput = typeof CodeQualityConnectionTestInput.Type;

export const CodeQualityProbe = Schema.Literals(["ok", "failed", "unknown"]);
export type CodeQualityProbe = typeof CodeQualityProbe.Type;

export const CodeQualityConnectionTestResult = Schema.Struct({
  ok: Schema.Boolean,
  /** What to fix, or what was confirmed. */
  message: Schema.String,
  server: CodeQualityProbe,
  token: CodeQualityProbe,
  project: CodeQualityProbe,
  browse: CodeQualityProbe,
  administerIssues: CodeQualityProbe,
  /** The key that was checked, after reading `sonar-project.properties`. */
  projectKey: Schema.NullOr(Schema.String),
});
export type CodeQualityConnectionTestResult = typeof CodeQualityConnectionTestResult.Type;

/** A connection is per project and SonarQube keys a pull request by its number alone. */
const pullRequestFields = { projectId: ProjectId, number: PositiveInt };

/** How SonarQube rates an issue against one software quality. Unknown values pass through. */
export const CodeQualityImpact = Schema.Struct({
  softwareQuality: Schema.String,
  severity: Schema.String,
});
export type CodeQualityImpact = typeof CodeQualityImpact.Type;

export const CodeQualityIssueStatus = Schema.Literals([
  "open",
  "accepted",
  "false_positive",
  "fixed",
]);
export type CodeQualityIssueStatus = typeof CodeQualityIssueStatus.Type;

/** One step of an issue that spans several places, in the order SonarQube reports them. */
export const CodeQualityIssueLocation = Schema.Struct({
  path: Schema.NullOr(Path),
  line: Schema.NullOr(PositiveInt),
  message: Schema.String,
});
export type CodeQualityIssueLocation = typeof CodeQualityIssueLocation.Type;

/** A false positive an agent proposed; only the owner applies it. */
export const CodeQualityProposal = Schema.Struct({
  reason: Schema.String,
  proposedBy: Schema.String,
  proposedAt: IsoDateTime,
});
export type CodeQualityProposal = typeof CodeQualityProposal.Type;

/** Rule, message and location text come from SonarQube and the analysed code: untrusted data. */
export const CodeQualityIssue = Schema.Struct({
  key: IssueKey,
  ruleKey: Schema.String,
  ruleName: Schema.String,
  message: Schema.String,
  /** The rule's own severity, where the server still reports one. */
  severity: Schema.NullOr(Schema.String),
  impacts: Schema.Array(CodeQualityImpact),
  status: CodeQualityIssueStatus,
  /** Null for an issue on the whole file. */
  line: Schema.NullOr(PositiveInt),
  endLine: Schema.NullOr(PositiveInt),
  url: Schema.String,
  locations: Schema.Array(CodeQualityIssueLocation),
  proposal: Schema.optionalKey(CodeQualityProposal),
});
export type CodeQualityIssue = typeof CodeQualityIssue.Type;

export const CodeQualityLineCoverage = Schema.Struct({
  line: PositiveInt,
  state: Schema.Literals(["uncovered", "partial"]),
});
export type CodeQualityLineCoverage = typeof CodeQualityLineCoverage.Type;

export const CodeQualityFileAnnotations = Schema.Struct({
  path: Path,
  issues: Schema.Array(CodeQualityIssue),
  /** Changed lines only; a covered line is not listed. */
  coverage: Schema.Array(CodeQualityLineCoverage),
});
export type CodeQualityFileAnnotations = typeof CodeQualityFileAnnotations.Type;

export const CodeQualityAnnotationsInput = Schema.Struct({
  ...pullRequestFields,
  /** The files in view. Annotations for other files are never sent. */
  paths: Schema.Array(Path).check(Schema.isMaxLength(500)),
});
export type CodeQualityAnnotationsInput = typeof CodeQualityAnnotationsInput.Type;

export const CodeQualityAvailability = Schema.Literals([
  /** Annotations are from the pull request's own analysis. */
  "ready",
  /** From the source branch's analysis: the edition has no pull request analysis. */
  "branch",
  "waiting",
  "not_configured",
  /** The server could not be asked; `message` says what to fix. */
  "unknown",
]);
export type CodeQualityAvailability = typeof CodeQualityAvailability.Type;

export const CodeQualityAnnotations = Schema.Struct({
  availability: CodeQualityAvailability,
  message: Schema.NullOr(Schema.String),
  /** Changes only when SonarQube analysed the pull request again. */
  analysisId: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  files: Schema.Array(CodeQualityFileAnnotations),
  /** Whether the stored token may accept, dismiss and reopen issues. */
  canTriage: Schema.Boolean,
});
export type CodeQualityAnnotations = typeof CodeQualityAnnotations.Type;

export const CodeQualityTriageAction = Schema.Literals(["accept", "false_positive", "reopen"]);
export type CodeQualityTriageAction = typeof CodeQualityTriageAction.Type;

export const CodeQualityTriageInput = Schema.Struct({
  ...pullRequestFields,
  issueKey: IssueKey,
  action: CodeQualityTriageAction,
  /** Required to accept or dismiss; posted on the issue before its status changes. */
  reason: Schema.optionalKey(bounded(2000)),
});
export type CodeQualityTriageInput = typeof CodeQualityTriageInput.Type;

export const CodeQualityTriageResult = Schema.Struct({
  issueKey: IssueKey,
  status: CodeQualityIssueStatus,
});
export type CodeQualityTriageResult = typeof CodeQualityTriageResult.Type;

export const CodeQualityIssueDescribeInput = Schema.Struct({
  ...pullRequestFields,
  issueKey: IssueKey,
});
export type CodeQualityIssueDescribeInput = typeof CodeQualityIssueDescribeInput.Type;

/** The issue and its rule's guidance as bounded plain text, for handing to an agent. */
export const CodeQualityIssueDescription = Schema.Struct({
  path: Schema.NullOr(Path),
  text: Schema.String,
});
export type CodeQualityIssueDescription = typeof CodeQualityIssueDescription.Type;

export const CodeQualityErrorReason = Schema.Literals([
  "not_configured",
  "invalid_request",
  "unauthenticated",
  "forbidden",
  "not_found",
  "rate_limited",
  "unavailable",
  "permission_denied",
]);
export type CodeQualityErrorReason = typeof CodeQualityErrorReason.Type;

export class CodeQualityError extends Schema.TaggedError<CodeQualityError>()("CodeQualityError", {
  reason: CodeQualityErrorReason,
  message: Schema.String,
}) {}
