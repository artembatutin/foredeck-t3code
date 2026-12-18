import {
  type WorkComment,
  type WorkItemChild,
  type WorkItemRelated,
  WorkItemId,
  type WorkItemParent,
  type WorkItemSummary,
  type WorkPriority,
  type WorkSourceId,
  type WorkTimeLog,
  type WorkTimePersonTotal,
  type WorkTimeTotals,
  type WorkTimeTracking,
  type WorkTransition,
  type WorkVersion,
  WORK_FIX_VERSIONS_MAX,
  WORK_TIME_LOGS_MAX,
} from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { BODY_MAX_CHARS, COMMENTS_MAX, truncateText } from "../../model/bounds.ts";
import { workItemContentFingerprint } from "../../model/scope.ts";
import { fromJiraStatusCategory } from "../../model/status.ts";
import type { WorkSourceItemDetail } from "../WorkSourceAdapter.ts";
import { adfToMarkdown } from "./adf.ts";
import { normalizeIssueKey } from "./jql.ts";

/** The Jira issue JSON Work reads. Every field is optional: workflows and screens hide fields. */

const StatusJson = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  statusCategory: Schema.optional(Schema.Struct({ key: Schema.optional(Schema.String) })),
});

const LinkedIssueJson = Schema.Struct({
  key: Schema.String,
  fields: Schema.optional(Schema.Struct({ status: Schema.optional(StatusJson) })),
});

const PersonJson = Schema.Struct({
  accountId: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
});

/** Present on an issue only where its project tracks time; empty while it has none. */
const TimeTrackingJson = Schema.Struct({
  originalEstimate: Schema.optional(Schema.String),
  remainingEstimate: Schema.optional(Schema.String),
  timeSpent: Schema.optional(Schema.String),
  originalEstimateSeconds: Schema.optional(Schema.Number),
  remainingEstimateSeconds: Schema.optional(Schema.Number),
  timeSpentSeconds: Schema.optional(Schema.Number),
});

const WorklogJson = Schema.Struct({
  id: Schema.String,
  author: Schema.optional(Schema.NullOr(PersonJson)),
  comment: Schema.optional(Schema.Unknown),
  started: Schema.String,
  timeSpent: Schema.optional(Schema.String),
  timeSpentSeconds: Schema.optional(Schema.Number),
});

/** A page of an issue's work logs, oldest first, as the issue's field or its own endpoint holds it. */
const WorklogPageJson = Schema.Struct({
  startAt: Schema.optional(Schema.Int),
  total: Schema.optional(Schema.Int),
  worklogs: Schema.Array(WorklogJson),
});
export type WorklogPageJson = typeof WorklogPageJson.Type;

export const IssueFieldsJson = Schema.Struct({
  summary: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.NullOr(StatusJson)),
  resolution: Schema.optional(
    Schema.NullOr(Schema.Struct({ name: Schema.optional(Schema.String) })),
  ),
  assignee: Schema.optional(
    Schema.NullOr(
      Schema.Struct({ accountId: Schema.String, displayName: Schema.optional(Schema.String) }),
    ),
  ),
  priority: Schema.optional(
    Schema.NullOr(
      Schema.Struct({ id: Schema.optional(Schema.String), name: Schema.optional(Schema.String) }),
    ),
  ),
  issuetype: Schema.optional(
    Schema.NullOr(
      Schema.Struct({ id: Schema.optional(Schema.String), name: Schema.optional(Schema.String) }),
    ),
  ),
  /** Jira names the parent's summary, status and type here, so no request reads them. */
  parent: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        key: Schema.String,
        fields: Schema.optional(
          Schema.Struct({
            summary: Schema.optional(Schema.NullOr(Schema.String)),
            status: Schema.optional(Schema.NullOr(StatusJson)),
            issuetype: Schema.optional(
              Schema.NullOr(Schema.Struct({ name: Schema.optional(Schema.String) })),
            ),
          }),
        ),
      }),
    ),
  ),
  updated: Schema.optional(Schema.NullOr(Schema.String)),
  created: Schema.optional(Schema.NullOr(Schema.String)),
  labels: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  fixVersions: Schema.optional(
    Schema.NullOr(Schema.Array(Schema.Struct({ name: Schema.optional(Schema.String) }))),
  ),
  issuelinks: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          id: Schema.optional(Schema.String),
          type: Schema.optional(Schema.Struct({ name: Schema.optional(Schema.String) })),
          inwardIssue: Schema.optional(LinkedIssueJson),
          outwardIssue: Schema.optional(LinkedIssueJson),
        }),
      ),
    ),
  ),
  subtasks: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          key: Schema.String,
          fields: Schema.optional(
            Schema.Struct({
              summary: Schema.optional(Schema.String),
              status: Schema.optional(StatusJson),
            }),
          ),
        }),
      ),
    ),
  ),
  description: Schema.optional(Schema.Unknown),
  timetracking: Schema.optional(Schema.NullOr(TimeTrackingJson)),
  worklog: Schema.optional(Schema.NullOr(WorklogPageJson)),
});

const TransitionJson = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  to: Schema.optional(StatusJson),
  fields: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        required: Schema.optional(Schema.Boolean),
        allowedValues: Schema.optional(
          Schema.Array(
            Schema.Struct({
              id: Schema.optional(Schema.String),
              name: Schema.optional(Schema.String),
            }),
          ),
        ),
      }),
    ),
  ),
});
export type TransitionJson = typeof TransitionJson.Type;

export const IssueJson = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  fields: IssueFieldsJson,
  transitions: Schema.optional(Schema.Array(TransitionJson)),
});
export type IssueJson = typeof IssueJson.Type;

export const SearchResponse = Schema.fromJsonString(
  Schema.Struct({
    issues: Schema.Array(IssueJson),
    nextPageToken: Schema.optional(Schema.NullOr(Schema.String)),
    isLast: Schema.optional(Schema.Boolean),
  }),
);
export const IssueResponse = Schema.fromJsonString(IssueJson);
const CommentJson = Schema.Struct({
  id: Schema.String,
  author: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        accountId: Schema.optional(Schema.String),
        displayName: Schema.optional(Schema.String),
      }),
    ),
  ),
  body: Schema.optional(Schema.Unknown),
  created: Schema.String,
  updated: Schema.optional(Schema.NullOr(Schema.String)),
});
export const CommentsResponse = Schema.fromJsonString(
  Schema.Struct({
    startAt: Schema.optional(Schema.Int),
    total: Schema.optional(Schema.Int),
    comments: Schema.Array(CommentJson),
  }),
);
export const CommentResponse = Schema.fromJsonString(CommentJson);
export const TransitionsResponse = Schema.fromJsonString(
  Schema.Struct({ transitions: Schema.Array(TransitionJson) }),
);
export const UsersResponse = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      accountId: Schema.String,
      displayName: Schema.optional(Schema.String),
      /** Hidden unless the account's privacy settings show it. */
      emailAddress: Schema.optional(Schema.String),
      avatarUrls: Schema.optional(Schema.Struct({ "24x24": Schema.optional(Schema.String) })),
    }),
  ),
);
export const CreatedResponse = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, key: Schema.String }),
);
export const IssueLinkTypesResponse = Schema.fromJsonString(
  Schema.Struct({ issueLinkTypes: Schema.Array(Schema.Struct({ name: Schema.String })) }),
);
export const CommentCreatedResponse = Schema.fromJsonString(Schema.Struct({ id: Schema.String }));
export const WorklogsResponse = Schema.fromJsonString(WorklogPageJson);
export const WorklogCreatedResponse = Schema.fromJsonString(Schema.Struct({ id: Schema.String }));
export const IssueTypesResponse = Schema.fromJsonString(
  Schema.Struct({
    issueTypes: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          subtask: Schema.optional(Schema.Boolean),
          hierarchyLevel: Schema.optional(Schema.Number),
        }),
      ),
    ),
    values: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          subtask: Schema.optional(Schema.Boolean),
          hierarchyLevel: Schema.optional(Schema.Number),
        }),
      ),
    ),
  }),
);
const CreateField = Schema.Struct({ fieldId: Schema.optional(Schema.String) });
/** `GET /issue/createmeta/{project}/issuetypes/{id}`: the fields a create of that type takes. */
export const CreateFieldsResponse = Schema.fromJsonString(
  Schema.Struct({
    fields: Schema.optional(Schema.Array(CreateField)),
    values: Schema.optional(Schema.Array(CreateField)),
  }),
);
export const MyselfResponse = Schema.fromJsonString(Schema.Struct({ accountId: Schema.String }));
export const ProjectResponse = Schema.fromJsonString(
  Schema.Struct({ id: Schema.optional(Schema.String), key: Schema.String }),
);
const VersionJson = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  releaseDate: Schema.optional(Schema.NullOr(Schema.String)),
  released: Schema.optional(Schema.Boolean),
  archived: Schema.optional(Schema.Boolean),
});
/** `GET /project/{key}/versions`: every version of the project, in its own order. */
export const VersionsResponse = Schema.fromJsonString(Schema.Array(VersionJson));
export const VersionResponse = Schema.fromJsonString(VersionJson);
/** `POST /search/approximate-count`: how many issues a search matches. */
export const IssueCountResponse = Schema.fromJsonString(Schema.Struct({ count: Schema.Number }));

export const toVersion = (version: typeof VersionJson.Type): WorkVersion => ({
  id: version.id,
  name: version.name,
  releaseDate: version.releaseDate ?? null,
  released: version.released === true,
  archived: version.archived === true,
});
/** `GET /project/{key}/statuses`: each issue type with the statuses of its workflow. */
export const ProjectStatusesResponse = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      statuses: Schema.optional(
        Schema.Array(
          Schema.Struct({
            id: Schema.optional(Schema.String),
            name: Schema.String,
            statusCategory: Schema.optional(Schema.Struct({ key: Schema.optional(Schema.String) })),
          }),
        ),
      ),
    }),
  ),
);
export const ServerInfoResponse = Schema.fromJsonString(
  Schema.Struct({ deploymentType: Schema.optional(Schema.String) }),
);

/** The fields a search asks for; everything else Jira would send stays on the server. */
export const SEARCH_FIELDS = [
  "summary",
  "status",
  "resolution",
  "assignee",
  "issuetype",
  "priority",
  "parent",
  "updated",
  "created",
  "labels",
  "fixVersions",
  "issuelinks",
] as const;

// Jira's default names and the common Bugzilla-style ones a scheme takes them from.
const PRIORITY_BY_NAME: Readonly<Record<string, WorkPriority>> = {
  blocker: "high",
  critical: "high",
  highest: "high",
  high: "high",
  major: "high",
  medium: "medium",
  normal: "medium",
  low: "low",
  minor: "low",
  lowest: "low",
  trivial: "low",
};

/**
 * The Work level a Jira priority reads as: by its name, else by its third of the scheme it sits
 * in. A name Work does not know, read without its scheme, reads as medium, never as none.
 */
export const jiraPriorityLevel = (
  name: string,
  place?: { readonly index: number; readonly count: number },
): WorkPriority => {
  const named = PRIORITY_BY_NAME[name.trim().toLowerCase()];
  if (named !== undefined) return named;
  if (place === undefined || place.count < 2) return "medium";
  const third = Math.min(2, Math.floor((place.index * 3) / place.count));
  return third === 0 ? "high" : third === 1 ? "medium" : "low";
};

/** `GET /priority/search?projectId=`: the priorities of the project's scheme, in its order. */
export const PrioritySearchResponse = Schema.fromJsonString(
  Schema.Struct({
    values: Schema.optional(
      Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
    ),
  }),
);

export const PRIORITY_NAMES: Readonly<Record<WorkPriority, string>> = {
  high: "High",
  medium: "Medium",
  low: "Low",
};

const statusOf = (
  status: typeof StatusJson.Type | null | undefined,
  resolution: string | null | undefined,
) => fromJiraStatusCategory(status?.statusCategory?.key ?? "", resolution);

/** The link type `blockedBy` reads and writes. */
export const BLOCKS_LINK_TYPE = "Blocks";

/**
 * Every inward "Blocks" link: the blocking issue is the link's `inwardIssue`, so a link posted
 * with the blocker as `inwardIssue` and the blocked issue as `outwardIssue` reads back here.
 */
export const blockerLinksOf = (fields: typeof IssueFieldsJson.Type) =>
  (fields.issuelinks ?? []).flatMap((link) =>
    link.type?.name === BLOCKS_LINK_TYPE && link.inwardIssue !== undefined
      ? [
          {
            id: link.id,
            key: normalizeIssueKey(link.inwardIssue.key),
            done: link.inwardIssue.fields?.status?.statusCategory?.key === "done",
          },
        ]
      : [],
  );

/** Blocked by an inward "Blocks" link to an issue that is not done. */
const blockersOf = (fields: typeof IssueFieldsJson.Type) =>
  blockerLinksOf(fields).flatMap((link) => (link.done ? [] : [WorkItemId.make(link.key)]));

const blockingOf = (fields: typeof IssueFieldsJson.Type) =>
  (fields.issuelinks ?? []).flatMap((link) =>
    link.type?.name === BLOCKS_LINK_TYPE && link.outwardIssue !== undefined
      ? [WorkItemId.make(normalizeIssueKey(link.outwardIssue.key))]
      : [],
  );

/** Every issue a "Blocks" link names either way, where the link carries its status. */
const relatedOf = (fields: typeof IssueFieldsJson.Type): Array<WorkItemRelated> =>
  (fields.issuelinks ?? []).flatMap((link) => {
    const other =
      link.type?.name === BLOCKS_LINK_TYPE ? (link.inwardIssue ?? link.outwardIssue) : undefined;
    const status = other?.fields?.status;
    if (other === undefined || status === undefined) return [];
    const key = normalizeIssueKey(other.key);
    return [
      {
        itemId: WorkItemId.make(key),
        key,
        status: fromJiraStatusCategory(status.statusCategory?.key ?? "", null),
        ...(status.name === undefined ? {} : { statusName: status.name }),
      },
    ];
  });

export const toSummary = (
  sourceId: WorkSourceId,
  siteOrigin: string,
  issue: IssueJson,
): WorkItemSummary => {
  const key = normalizeIssueKey(issue.key);
  const fields = issue.fields;
  const blockers = blockersOf(fields);
  const updated = fields.updated ?? null;
  const created = Option.getOrUndefined(parseTimestamp(fields.created ?? ""));
  const summary = (fields.summary ?? "").replace(/[\r\n]+/g, " ").trim();
  return {
    ref: { sourceId, itemId: WorkItemId.make(key) },
    kind: "jira",
    key,
    title: summary.length === 0 ? key : summary.slice(0, 512),
    status: statusOf(fields.status, fields.resolution?.name),
    nativeStatus:
      fields.status?.name === undefined
        ? null
        : { id: fields.status.id ?? fields.status.name, name: fields.status.name },
    ...(fields.issuetype?.name === undefined
      ? {}
      : {
          nativeType: {
            id: fields.issuetype.id ?? fields.issuetype.name,
            name: fields.issuetype.name,
          },
        }),
    blocked: blockers.length > 0,
    priority: fields.priority?.name === undefined ? null : jiraPriorityLevel(fields.priority.name),
    ...(fields.priority?.name === undefined
      ? {}
      : {
          nativePriority: {
            id: fields.priority.id ?? fields.priority.name,
            name: fields.priority.name,
          },
        }),
    labels: (fields.labels ?? []).slice(0, 32),
    fixVersions: (fields.fixVersions ?? [])
      .flatMap((version) => (version.name === undefined ? [] : [version.name]))
      .slice(0, WORK_FIX_VERSIONS_MAX),
    assignee:
      fields.assignee === null || fields.assignee === undefined
        ? null
        : {
            id: fields.assignee.accountId,
            label: fields.assignee.displayName ?? fields.assignee.accountId,
          },
    parent: fields.parent ? WorkItemId.make(normalizeIssueKey(fields.parent.key)) : null,
    blockedBy: blockers.slice(0, 50),
    url: `${siteOrigin}/browse/${key}`,
    nativeId: issue.id,
    updatedAt: updated === null ? null : normalizeTimestamp(updated),
    ...(created === undefined ? {} : { createdAt: created }),
    revision: updated ?? `${issue.id}`,
    invalid: null,
  };
};

/** Jira writes `2026-10-20T10:00:00.000+0000`; Work's contracts want an ISO instant. */
const normalizeTimestamp = (value: string): string =>
  Option.getOrElse(parseTimestamp(value), () => value);

const parseTimestamp = (value: string): Option.Option<string> =>
  Option.map(DateTime.make(value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")), DateTime.formatIso);

/** A transition as Work offers it; one that needs fields beyond a resolution is listed but refused. */
export const toTransition = (transition: TransitionJson): WorkTransition => {
  const required = Object.entries(transition.fields ?? {}).filter(
    ([name, field]) => field.required === true && name !== "resolution",
  );
  return {
    id: transition.id,
    name: transition.name,
    to: statusOf(transition.to, undefined),
    toName: transition.to?.name ?? transition.name,
    requiresFields: required.length > 0,
    ...(required.length === 1 && required[0]![0] === "comment" ? { needsComment: true } : {}),
  };
};

type CommentJson = typeof CommentJson.Type;

/** A comment's text, as Markdown from its ADF body, whole. */
export const commentText = (comment: CommentJson) => adfToMarkdown(comment.body ?? null).markdown;

/** `me` is the account the source signs in as, whose comments are its own to edit and delete. */
export const toComment = (comment: CommentJson, me?: string): WorkComment => {
  const read = adfToMarkdown(comment.body ?? null, { mentions: true });
  const body = truncateText(read.markdown, 16_000);
  const accountId = comment.author?.accountId;
  return {
    id: comment.id,
    author:
      comment.author === null || comment.author === undefined
        ? null
        : {
            id: accountId ?? "",
            label: comment.author.displayName ?? accountId ?? "Unknown",
          },
    body: body.text,
    createdAt: normalizeTimestamp(comment.created),
    updatedAt: comment.updated ? normalizeTimestamp(comment.updated) : null,
    ...(me !== undefined && accountId === me ? { mine: true } : {}),
    ...(comment.updated && comment.updated !== comment.created ? { edited: true } : {}),
    ...(read.lossy || body.truncated ? { partial: true } : {}),
    ...(read.mentions === undefined ? {} : { mentions: read.mentions.slice(0, 50) }),
  };
};

/** The page of comments the detail and each older page ask for, newest first. */
export const COMMENTS_PAGE_SIZE = 50;

/**
 * A page of comments read newest first from `startAt`, shown oldest first, with the cursor of the
 * page before it: the offset of the next older comment.
 */
export const toCommentsPage = (
  page: typeof CommentsResponse.Type,
  startAt: number,
  me: string | undefined,
): { readonly comments: ReadonlyArray<WorkComment>; readonly cursor: string | undefined } => {
  const end = startAt + page.comments.length;
  const more =
    page.total === undefined ? page.comments.length >= COMMENTS_PAGE_SIZE : page.total > end;
  return {
    comments: page.comments.toReversed().map((comment) => toComment(comment, me)),
    cursor: more && page.comments.length > 0 ? String(end) : undefined,
  };
};

const seconds = (value: number | undefined): number | null =>
  value === undefined || !Number.isFinite(value) ? null : Math.max(0, Math.round(value));

/** An issue's three time totals; all null for an issue that reads no time tracking. */
export const toTimeTotals = (
  tracking: typeof TimeTrackingJson.Type | null | undefined,
): WorkTimeTotals => ({
  originalEstimate: tracking?.originalEstimate ?? null,
  originalEstimateSeconds: seconds(tracking?.originalEstimateSeconds),
  timeSpent: tracking?.timeSpent ?? null,
  timeSpentSeconds: seconds(tracking?.timeSpentSeconds),
  remaining: tracking?.remainingEstimate ?? null,
  remainingSeconds: seconds(tracking?.remainingEstimateSeconds),
});

/** Time per author over `page`'s logs, most first. */
const timePerPerson = (
  page: WorklogPageJson,
  me: string | undefined,
): Array<WorkTimePersonTotal> => {
  const people = new Map<string, WorkTimePersonTotal>();
  for (const log of page.worklogs) {
    const id = log.author?.accountId ?? "";
    const before = people.get(id);
    people.set(id, {
      person:
        before?.person ??
        (log.author === null || log.author === undefined
          ? null
          : { id, label: log.author.displayName ?? log.author.accountId ?? "Unknown" }),
      seconds: (before?.seconds ?? 0) + (seconds(log.timeSpentSeconds) ?? 0),
      logs: (before?.logs ?? 0) + 1,
      mine: me !== undefined && id === me,
    });
  }
  return [...people.values()].toSorted(
    (left, right) =>
      right.seconds - left.seconds ||
      (left.person?.label ?? "").localeCompare(right.person?.label ?? ""),
  );
};

/**
 * An issue's time: its three totals, the latest of `page`'s logs, newest first, and the time per
 * person over all of `page`'s logs. `me` is the account the source signs in as, whose logs are its
 * own to delete.
 */
export const toTimeTracking = (
  tracking: typeof TimeTrackingJson.Type,
  page: WorklogPageJson,
  me: string | undefined,
): WorkTimeTracking => {
  const logs = page.worklogs
    .map((log): WorkTimeLog & { readonly at: number } => {
      const startedAt = normalizeTimestamp(log.started);
      return {
        id: log.id,
        author:
          log.author === null || log.author === undefined
            ? null
            : {
                id: log.author.accountId ?? "",
                label: log.author.displayName ?? log.author.accountId ?? "Unknown",
              },
        timeSpent: log.timeSpent ?? "",
        seconds: seconds(log.timeSpentSeconds) ?? 0,
        startedAt,
        note: truncateText(adfToMarkdown(log.comment ?? null).markdown, 16_000).text,
        mine: me !== undefined && log.author?.accountId === me,
        at: Date.parse(startedAt),
      };
    })
    .toSorted((left, right) => (right.at || 0) - (left.at || 0))
    .slice(0, WORK_TIME_LOGS_MAX)
    .map(({ at: _at, ...log }) => log);
  const total = page.total ?? page.worklogs.length;
  return {
    ...toTimeTotals(tracking),
    logs,
    logsTruncated: total > logs.length,
    people: timePerPerson(page, me),
    ...(total > page.worklogs.length ? { peopleLatest: page.worklogs.length } : {}),
  };
};

const childrenOf = (issue: IssueJson, found: ReadonlyArray<IssueJson>): Array<WorkItemChild> => {
  const children = new Map<string, WorkItemChild>();
  for (const child of [...found, ...(issue.fields.subtasks ?? [])]) {
    const key = normalizeIssueKey(child.key);
    if (key === normalizeIssueKey(issue.key) || children.has(key)) continue;
    children.set(key, {
      itemId: WorkItemId.make(key),
      key,
      title: child.fields?.summary ?? child.key,
      status: statusOf(child.fields?.status, undefined),
    });
  }
  return [...children.values()];
};

/** `PROJ` of `PROJ-12`. */
const projectOfKey = (key: string) => key.slice(0, key.lastIndexOf("-"));

/** The parent the issue's own `parent` field names; in the source when it shares the project. */
const parentOf = (siteOrigin: string, issue: IssueJson): WorkItemParent | undefined => {
  const parent = issue.fields.parent;
  if (parent === null || parent === undefined) return undefined;
  const key = normalizeIssueKey(parent.key);
  const fields = parent.fields;
  const title = (fields?.summary ?? "").replace(/[\r\n]+/g, " ").trim();
  return {
    key,
    title: title.length === 0 ? key : title.slice(0, 512),
    status: statusOf(fields?.status, undefined),
    ...(fields?.status?.name === undefined ? {} : { statusName: fields.status.name }),
    ...(fields?.issuetype?.name === undefined ? {} : { typeName: fields.issuetype.name }),
    url: `${siteOrigin}/browse/${key}`,
    inSource: projectOfKey(key) === projectOfKey(normalizeIssueKey(issue.key)),
  };
};

/** An issue's description as a parent read returns it: Markdown, cut to the wire, marked when lossy. */
export const toParentBody = (issue: IssueJson) => {
  const body = adfToMarkdown(issue.fields.description ?? null);
  const bounded = truncateText(body.markdown, BODY_MAX_CHARS);
  return {
    body: bounded.text,
    bodyTruncated: bounded.truncated,
    bodyFidelity: body.lossy ? ("lossy" as const) : ("exact" as const),
  };
};

const encodeDocument = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const toDetail = (
  sourceId: WorkSourceId,
  siteOrigin: string,
  issue: IssueJson,
  comments: typeof CommentsResponse.Type,
  /** The project's issues whose parent this is, oldest first; sub-tasks missing here follow. */
  found: ReadonlyArray<IssueJson> = [],
  childrenMax = 50,
  /** The account the source signs in as, which marks its own comments. */
  me?: string,
): WorkSourceItemDetail => {
  const description = issue.fields.description ?? null;
  const body = adfToMarkdown(description);
  const bounded = truncateText(body.markdown, BODY_MAX_CHARS);
  const summary = toSummary(sourceId, siteOrigin, issue);
  const parent = parentOf(siteOrigin, issue);
  // Comments arrive newest first; the detail shows them oldest first like every other source.
  const page = toCommentsPage(comments, comments.startAt ?? 0, me);
  const shown: Array<WorkComment> = page.comments.slice(-COMMENTS_MAX);
  return {
    ...summary,
    body: bounded.text,
    bodyTruncated: bounded.truncated,
    bodyFidelity: body.lossy ? "lossy" : "exact",
    scopeFingerprint: workItemContentFingerprint({
      kind: "jira",
      title: summary.title,
      // A lossy body's Markdown holds placeholders, so an edit of what they stand for, such as a
      // table's cell, shows only in the document itself.
      body: body.lossy ? encodeDocument(description) : body.markdown,
      bodyTruncated: false,
      bodyFidelity: body.lossy ? "lossy" : "exact",
    }),
    comments: shown,
    commentsTruncated: (comments.total ?? comments.comments.length) > shown.length,
    ...(page.cursor === undefined || shown.length < page.comments.length
      ? {}
      : { commentsCursor: page.cursor }),
    children: childrenOf(issue, found).slice(0, childrenMax),
    ...(parent === undefined ? {} : { parentSummary: parent }),
    blocking: blockingOf(issue.fields),
    related: relatedOf(issue.fields),
    transitions: (issue.transitions ?? []).map(toTransition),
  };
};
