import {
  type WorkComment,
  type WorkItemChild,
  WorkItemId,
  type WorkItemSummary,
  type WorkSourceId,
  type WorkStatus,
} from "@t3tools/contracts/fd/work-management";
import * as Schema from "effect/Schema";

import { COMMENTS_MAX, BODY_MAX_CHARS, truncateText } from "../../model/bounds.ts";
import { workItemContentFingerprint } from "../../model/scope.ts";
import { fromGitHubState, type GitHubStateReason } from "../../model/status.ts";
import type { WorkSourceItemDetail } from "../WorkSourceAdapter.ts";

/**
 * The GitHub issue JSON Work reads, decoded leniently: optional fields an older server omits
 * stay absent instead of failing the read, and enum values GitHub adds later read as unknown.
 */

const Connection = <S extends Schema.Top>(node: S) =>
  Schema.Struct({ nodes: Schema.Array(Schema.NullOr(node)) });

const Actor = Schema.Struct({
  login: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
});

const CommentJson = Schema.Struct({
  id: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
  lastEditedAt: Schema.optional(Schema.NullOr(Schema.String)),
  viewerDidAuthor: Schema.optional(Schema.Boolean),
  author: Schema.optional(Schema.NullOr(Schema.Struct({ login: Schema.String }))),
});
type CommentJson = typeof CommentJson.Type;

const CommentsPageInfo = Schema.Struct({
  hasPreviousPage: Schema.Boolean,
  startCursor: Schema.NullOr(Schema.String),
});

export const IssueSummaryJson = Schema.Struct({
  id: Schema.String,
  number: Schema.Int,
  title: Schema.String,
  state: Schema.String,
  stateReason: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.String,
  updatedAt: Schema.String,
  labels: Schema.optional(Schema.NullOr(Connection(Schema.Struct({ name: Schema.String })))),
  assignees: Schema.optional(Schema.NullOr(Connection(Actor))),
  parent: Schema.optional(Schema.NullOr(Schema.Struct({ number: Schema.Int }))),
  issueDependenciesSummary: Schema.optional(
    Schema.NullOr(Schema.Struct({ blockedBy: Schema.Int })),
  ),
  blockedBy: Schema.optional(
    Schema.NullOr(Connection(Schema.Struct({ number: Schema.Int, state: Schema.String }))),
  ),
});
export type IssueSummaryJson = typeof IssueSummaryJson.Type;

export const IssueDetailJson = Schema.Struct({
  ...IssueSummaryJson.fields,
  body: Schema.optional(Schema.NullOr(Schema.String)),
  subIssues: Schema.optional(
    Schema.NullOr(
      Connection(
        Schema.Struct({
          number: Schema.Int,
          title: Schema.String,
          state: Schema.String,
          stateReason: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    ),
  ),
  blocking: Schema.optional(
    Schema.NullOr(
      Connection(
        Schema.Struct({
          number: Schema.Int,
          state: Schema.optional(Schema.String),
          stateReason: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    ),
  ),
  comments: Schema.Struct({
    totalCount: Schema.Int,
    pageInfo: Schema.optional(CommentsPageInfo),
    nodes: Schema.Array(Schema.NullOr(CommentJson)),
  }),
});
export type IssueDetailJson = typeof IssueDetailJson.Type;

const PageInfo = Schema.Struct({
  hasNextPage: Schema.Boolean,
  endCursor: Schema.NullOr(Schema.String),
});

export const IssueListResponse = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.NullOr(
        Schema.Struct({
          issues: Schema.Struct({
            pageInfo: PageInfo,
            nodes: Schema.Array(Schema.NullOr(IssueSummaryJson)),
          }),
        }),
      ),
    }),
  }),
);

/** Search nodes are a union; anything that is not an issue arrives as an empty object. */
export const IssueSearchResponse = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      search: Schema.Struct({
        pageInfo: PageInfo,
        nodes: Schema.Array(Schema.NullOr(Schema.Unknown)),
      }),
    }),
  }),
);

export const IssueDetailResponse = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.NullOr(Schema.Struct({ issue: Schema.NullOr(IssueDetailJson) })),
    }),
  }),
);

/** One page of an issue's comments, walking back from the newest. */
export const IssueCommentsResponse = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.NullOr(
        Schema.Struct({
          issue: Schema.NullOr(
            Schema.Struct({
              comments: Schema.Struct({
                pageInfo: CommentsPageInfo,
                nodes: Schema.Array(Schema.NullOr(CommentJson)),
              }),
            }),
          ),
        }),
      ),
    }),
  }),
);

/** An issue comment as `issueCommentQuery` reads it, with what it belongs to. */
export const IssueCommentNodeJson = Schema.Struct({
  ...CommentJson.fields,
  databaseId: Schema.Number,
  issue: Schema.Struct({ number: Schema.Int, repository: Schema.Struct({ id: Schema.String }) }),
});

/** One comment by node id; `node` is null, or another kind of node, for an id of no comment. */
export const IssueCommentResponse = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.NullOr(Schema.Struct({ id: Schema.String })),
      node: Schema.NullOr(Schema.Unknown),
    }),
  }),
);

export const IssueSnapshotsResponse = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.NullOr(Schema.Record(Schema.String, Schema.NullOr(IssueSummaryJson))),
    }),
  }),
);

export const AssignableUsersResponse = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.NullOr(
        Schema.Struct({
          assignableUsers: Connection(
            Schema.Struct({ ...Actor.fields, avatarUrl: Schema.optional(Schema.String) }),
          ),
        }),
      ),
    }),
  }),
);

/** The REST shapes a write answers with. */
export const RestIssueJson = Schema.fromJsonString(
  Schema.Struct({
    number: Schema.Int,
    node_id: Schema.String,
    updated_at: Schema.String,
    pull_request: Schema.optional(Schema.Unknown),
    /** Every assignee; GraphQL summaries only expose the first few. */
    assignees: Schema.optional(
      Schema.NullOr(Schema.Array(Schema.Struct({ login: Schema.String }))),
    ),
  }),
);
export const RestCommentJson = Schema.fromJsonString(Schema.Struct({ id: Schema.Number }));
export const RestRepositoryJson = Schema.fromJsonString(
  Schema.Struct({
    full_name: Schema.String,
    has_issues: Schema.optional(Schema.Boolean),
    permissions: Schema.optional(Schema.Struct({ push: Schema.optional(Schema.Boolean) })),
  }),
);
export const RestUserJson = Schema.fromJsonString(Schema.Struct({ login: Schema.String }));

const KNOWN_REASONS: ReadonlySet<string> = new Set([
  "completed",
  "not_planned",
  "duplicate",
  "reopened",
]);

/** An issue's Work status from GraphQL's upper-case enums. */
const issueStatus = (state: string, stateReason: string | null | undefined): WorkStatus => {
  const normalizedState = state.toLowerCase();
  if (normalizedState !== "open" && normalizedState !== "closed") return "unknown";
  const reason = stateReason?.toLowerCase();
  return fromGitHubState(
    normalizedState,
    reason !== undefined && KNOWN_REASONS.has(reason) ? (reason as GitHubStateReason) : null,
  );
};

/** `updated_at|node_id`: an edit anywhere on the issue moves it. */
const issueRevision = (updatedAt: string, nodeId: string) => `${updatedAt}|${nodeId}`;

const nodes = <A>(connection: { readonly nodes: ReadonlyArray<A | null> } | null | undefined) =>
  (connection?.nodes ?? []).filter((node): node is A => node !== null);

const isOpenState = (state: string) => state.toUpperCase() === "OPEN";

export const toSummary = (sourceId: WorkSourceId, issue: IssueSummaryJson): WorkItemSummary => {
  const blockers = nodes(issue.blockedBy).filter((blocker) => isOpenState(blocker.state));
  const assignee = nodes(issue.assignees)[0];
  return {
    ref: { sourceId, itemId: WorkItemId.make(String(issue.number)) },
    kind: "github",
    key: `#${issue.number}`,
    title:
      issue.title.trim().length === 0
        ? `Issue #${issue.number}`
        : issue.title.replace(/[\r\n]+/g, " ").slice(0, 512),
    status: issueStatus(issue.state, issue.stateReason),
    nativeStatus: null,
    // The summary counts open blockers beyond the bounded connection, unlike totalBlockedBy.
    blocked: (issue.issueDependenciesSummary?.blockedBy ?? 0) > 0 || blockers.length > 0,
    priority: null,
    labels: nodes(issue.labels)
      .map((label) => label.name)
      .slice(0, 32),
    assignee:
      assignee === undefined
        ? null
        : { id: assignee.login, label: assignee.name ?? assignee.login },
    parent: issue.parent ? WorkItemId.make(String(issue.parent.number)) : null,
    blockedBy: blockers.map((blocker) => WorkItemId.make(String(blocker.number))).slice(0, 50),
    url: issue.url,
    nativeId: issue.id,
    updatedAt: issue.updatedAt,
    revision: issueRevision(issue.updatedAt, issue.id),
    invalid: null,
  };
};

export const toComment = (comment: CommentJson): WorkComment => {
  const body = truncateText(comment.body, 16_000);
  return {
    id: comment.id,
    author: comment.author ? { id: comment.author.login, label: comment.author.login } : null,
    body: body.text,
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt ?? null,
    ...(comment.viewerDidAuthor === true ? { mine: true } : {}),
    ...(comment.lastEditedAt == null ? {} : { edited: true }),
    ...(body.truncated ? { partial: true } : {}),
  };
};

/** The cursor of the page before a page of comments, or undefined when no older comment is left. */
export const olderCommentsCursor = (
  pageInfo: typeof CommentsPageInfo.Type | undefined,
): string | undefined =>
  pageInfo?.hasPreviousPage === true && pageInfo.startCursor !== null
    ? pageInfo.startCursor
    : undefined;

const optionalCursor = (cursor: string | undefined) =>
  cursor === undefined ? {} : { commentsCursor: cursor };

export const toDetail = (sourceId: WorkSourceId, issue: IssueDetailJson): WorkSourceItemDetail => {
  const whole = issue.body ?? "";
  const body = truncateText(whole, BODY_MAX_CHARS);
  const comments: Array<WorkComment> = nodes(issue.comments).slice(-COMMENTS_MAX).map(toComment);
  const children: Array<WorkItemChild> = nodes(issue.subIssues).map((child) => ({
    itemId: WorkItemId.make(String(child.number)),
    key: `#${child.number}`,
    title: child.title,
    status: issueStatus(child.state, child.stateReason),
  }));
  return {
    ...toSummary(sourceId, issue),
    body: body.text,
    bodyTruncated: body.truncated,
    bodyFidelity: "exact",
    scopeFingerprint: workItemContentFingerprint({
      kind: "github",
      title: issue.title,
      body: whole,
      bodyTruncated: false,
      bodyFidelity: "exact",
    }),
    comments,
    commentsTruncated: issue.comments.totalCount > comments.length,
    ...optionalCursor(olderCommentsCursor(issue.comments.pageInfo)),
    children,
    blocking: nodes(issue.blocking).map((entry) => WorkItemId.make(String(entry.number))),
    related: [
      ...nodes(issue.blockedBy).filter((blocker) => isOpenState(blocker.state)),
      ...nodes(issue.blocking),
    ].flatMap((entry) =>
      entry.state === undefined
        ? []
        : [
            {
              itemId: WorkItemId.make(String(entry.number)),
              key: `#${entry.number}`,
              status: issueStatus(entry.state, "stateReason" in entry ? entry.stateReason : null),
            },
          ],
    ),
    transitions: [],
  };
};
