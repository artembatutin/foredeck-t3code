import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { CodeQualityIssueStatus } from "@t3tools/contracts/fd/code-quality";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  boundedSonarMessage,
  type CodeQualityDomainError,
  CodeQualityInvalid,
  CodeQualityNotConfigured,
  CodeQualityUnavailable,
} from "./errors.ts";
import { issueStatusOf } from "./issues.ts";
import type * as CodeQualityStore from "./persistence/CodeQualityStore.ts";
import type * as SonarClient from "./sonar/SonarClient.ts";

/**
 * The main branch's issues, for the Work source that lists them as a backlog. Work checks who is
 * asking before it calls; the token stays on this side and nothing here returns it.
 */

/** How many issues one backlog read takes at most; a larger backlog reads as incomplete. */
const BACKLOG_ISSUE_LIMIT = 2000;
const COMMENT_MAX = 2000;

const ISSUE_STATUSES: Readonly<Record<CodeQualityIssueStatus, ReadonlyArray<string>>> = {
  open: ["OPEN", "CONFIRMED"],
  accepted: ["ACCEPTED"],
  false_positive: ["FALSE_POSITIVE"],
  fixed: ["FIXED"],
};

export interface CodeQualityBacklogIssue {
  readonly key: string;
  readonly ruleKey: string;
  readonly ruleName: string;
  /** From the analysis base directory; null for an issue on no file. */
  readonly path: string | null;
  readonly line: number | null;
  readonly message: string;
  readonly status: CodeQualityIssueStatus;
  /** The impact severities SonarQube rates it with, or its rule's own where it has none. */
  readonly severities: ReadonlyArray<string>;
  readonly softwareQualities: ReadonlyArray<string>;
  readonly updatedAt: string | null;
  readonly comments: ReadonlyArray<{
    readonly id: string;
    readonly author: string | null;
    readonly text: string;
    readonly createdAt: string | null;
  }>;
}

export interface CodeQualityBacklogQuery {
  readonly statuses: ReadonlyArray<CodeQualityIssueStatus>;
  readonly severities?: ReadonlyArray<string>;
  readonly softwareQualities?: ReadonlyArray<string>;
  readonly ruleKeys?: ReadonlyArray<string>;
  readonly file?: string;
  readonly assignedToMe?: boolean;
  readonly comments?: boolean;
}

export interface CodeQualityBacklogPage {
  readonly issues: ReadonlyArray<CodeQualityBacklogIssue>;
  /** SonarQube has more issues than were read. */
  readonly truncated: boolean;
  /** Where the project's issues page lives, for links. */
  readonly browse: { readonly base: string; readonly host: string; readonly projectKey: string };
}

export interface CodeQualityBacklog {
  /** Succeeds with the server and project when the connection can read issues. */
  readonly check: (
    projectId: ProjectId,
  ) => Effect.Effect<CodeQualityBacklogPage["browse"], CodeQualityDomainError>;
  readonly issues: (
    projectId: ProjectId,
    query: CodeQualityBacklogQuery,
  ) => Effect.Effect<CodeQualityBacklogPage, CodeQualityDomainError>;
  /** Accepts the issues, posting the reason on each before its status changes. */
  readonly accept: (
    projectId: ProjectId,
    issueKeys: ReadonlyArray<string>,
    reason: string,
  ) => Effect.Effect<void, CodeQualityDomainError>;
  readonly reopen: (
    projectId: ProjectId,
    issueKeys: ReadonlyArray<string>,
  ) => Effect.Effect<void, CodeQualityDomainError>;
  readonly comment: (
    projectId: ProjectId,
    issueKey: string,
    text: string,
  ) => Effect.Effect<void, CodeQualityDomainError>;
  /** The rule's name and how to fix what it flags; null when it cannot be read. */
  readonly rule: (
    projectId: ProjectId,
    ruleKey: string,
  ) => Effect.Effect<{ readonly name: string; readonly guidance: string } | null>;
  readonly rememberGroups: (
    projectId: ProjectId,
    groups: ReadonlyArray<CodeQualityStore.BacklogGroup>,
  ) => Effect.Effect<void, CodeQualityDomainError>;
  readonly group: (
    projectId: ProjectId,
    itemId: string,
  ) => Effect.Effect<Option.Option<CodeQualityStore.BacklogGroup>, CodeQualityDomainError>;
}

const notConfigured = () => Effect.fail(new CodeQualityNotConfigured());

/** A server with no connection anywhere. */
export const inertBacklog: CodeQualityBacklog = {
  check: notConfigured,
  issues: notConfigured,
  accept: notConfigured,
  reopen: notConfigured,
  comment: notConfigured,
  rule: () => Effect.succeed(null),
  rememberGroups: notConfigured,
  group: notConfigured,
};

const positive = (line: number | undefined): number | null =>
  line !== undefined && Number.isInteger(line) && line >= 1 ? line : null;

const storeFailed = (detail: string) => (cause: unknown) =>
  new CodeQualityUnavailable({ detail, cause });

export const makeBacklog = (input: {
  readonly sonar: SonarClient.SonarClient;
  readonly store: CodeQualityStore.CodeQualityStore["Service"];
  readonly resolve: (
    projectId: ProjectId,
  ) => Effect.Effect<{ readonly target: SonarClient.SonarTarget }, CodeQualityDomainError>;
  readonly ruleOf: (
    target: SonarClient.SonarTarget,
    key: string,
  ) => Effect.Effect<{ readonly name: string; readonly guidance: string }, CodeQualityDomainError>;
}): CodeQualityBacklog => {
  const { sonar, store, resolve, ruleOf } = input;
  const browseOf = ({ server, projectKey }: SonarClient.SonarTarget) => ({
    base: server.base,
    host: server.host,
    projectKey,
  });

  return {
    check: Effect.fn("CodeQualityBacklog.check")(function* (projectId) {
      const { target } = yield* resolve(projectId);
      yield* sonar.project(target);
      return browseOf(target);
    }),
    issues: Effect.fn("CodeQualityBacklog.issues")(function* (projectId, query) {
      const { target } = yield* resolve(projectId);
      const statuses = [...new Set(query.statuses.flatMap((status) => ISSUE_STATUSES[status]))];
      const page = yield* sonar.issues(target, null, {
        statuses: statuses.join(","),
        limit: BACKLOG_ISSUE_LIMIT,
        filter: {
          ...(query.severities === undefined ? {} : { impactSeverities: query.severities }),
          ...(query.softwareQualities === undefined
            ? {}
            : { impactSoftwareQualities: query.softwareQualities }),
          ...(query.ruleKeys === undefined ? {} : { rules: query.ruleKeys }),
          ...(query.file === undefined ? {} : { file: query.file }),
          ...(query.assignedToMe === true ? { assignedToMe: true } : {}),
          ...(query.comments === true ? { comments: true } : {}),
        },
      });
      return {
        issues: page.issues.map((issue) => {
          const impacts = issue.impacts ?? [];
          return {
            key: issue.key,
            ruleKey: issue.rule,
            ruleName: boundedSonarMessage(page.ruleNames.get(issue.rule) ?? issue.rule),
            path: page.paths.get(issue.component) ?? null,
            line: positive(issue.line) ?? positive(issue.textRange?.startLine),
            message: boundedSonarMessage(issue.message ?? ""),
            status: issueStatusOf(issue),
            severities:
              impacts.length > 0
                ? impacts.map((impact) => impact.severity)
                : issue.severity === undefined
                  ? []
                  : [issue.severity],
            softwareQualities: impacts.map((impact) => impact.softwareQuality),
            updatedAt: issue.updateDate ?? null,
            comments: (issue.comments ?? []).map((comment) => ({
              id: comment.key,
              author: comment.login ?? null,
              text: comment.markdown ?? "",
              createdAt: comment.createdAt ?? null,
            })),
          };
        }),
        truncated: page.total > page.issues.length,
        browse: browseOf(target),
      };
    }),
    accept: Effect.fn("CodeQualityBacklog.accept")(function* (projectId, issueKeys, reason) {
      const text = reason.trim();
      if (text.length === 0) {
        return yield* new CodeQualityInvalid({
          detail: "Give a reason; it is posted on the issue for whoever reads it next.",
        });
      }
      const { target } = yield* resolve(projectId);
      for (const issueKey of issueKeys) {
        // The reason lands first, so an issue is never accepted on SonarQube without one.
        yield* sonar.addComment(target, issueKey, text.slice(0, COMMENT_MAX));
        yield* sonar.transition(target, issueKey, "accept");
      }
    }),
    reopen: Effect.fn("CodeQualityBacklog.reopen")(function* (projectId, issueKeys) {
      const { target } = yield* resolve(projectId);
      for (const issueKey of issueKeys) yield* sonar.transition(target, issueKey, "reopen");
    }),
    comment: Effect.fn("CodeQualityBacklog.comment")(function* (projectId, issueKey, text) {
      const { target } = yield* resolve(projectId);
      yield* sonar.addComment(target, issueKey, text.slice(0, COMMENT_MAX));
    }),
    rule: (projectId, ruleKey) =>
      resolve(projectId).pipe(
        Effect.flatMap(({ target }) => ruleOf(target, ruleKey)),
        Effect.orElseSucceed(() => null),
      ),
    rememberGroups: (projectId, groups) =>
      store
        .rememberGroups(projectId, groups)
        .pipe(Effect.mapError(storeFailed("The backlog's items could not be recorded."))),
    group: (projectId, itemId) =>
      store
        .group(projectId, itemId)
        .pipe(Effect.mapError(storeFailed("The backlog's items could not be read."))),
  };
};
