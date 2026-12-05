import {
  type WorkComment,
  WorkItemId,
  type WorkItemSummary,
  type WorkPerson,
  type WorkPriority,
  type WorkSourceId,
  type WorkTransition,
} from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  BODY_MAX_CHARS,
  COMMENT_MAX_CHARS,
  COMMENTS_MAX,
  truncateText,
} from "../../model/bounds.ts";
import { workItemContentFingerprint } from "../../model/scope.ts";
import { fromSentryStatus, SENTRY_TRANSITIONS } from "../../model/status.ts";
import type { WorkSourceItemDetail } from "../WorkSourceAdapter.ts";
import { type EventJson, renderEventBody, scrubText } from "./eventBody.ts";

/** The Sentry JSON Work reads. Nearly every field is optional: versions and plans differ. */

const nullish = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));
const Count = Schema.Union([Schema.Number, Schema.String]);

const ActorJson = Schema.Struct({
  type: nullish(Schema.String),
  id: nullish(Count),
  name: nullish(Schema.String),
});

export const IssueJson = Schema.Struct({
  id: Schema.String,
  shortId: Schema.String,
  title: nullish(Schema.String),
  culprit: nullish(Schema.String),
  level: nullish(Schema.String),
  status: nullish(Schema.String),
  substatus: nullish(Schema.String),
  priority: nullish(Schema.String),
  count: nullish(Count),
  userCount: nullish(Count),
  firstSeen: nullish(Schema.String),
  lastSeen: nullish(Schema.String),
  assignedTo: nullish(ActorJson),
  permalink: nullish(Schema.String),
  project: nullish(Schema.Struct({ slug: nullish(Schema.String) })),
});
export type IssueJson = typeof IssueJson.Type;

const NoteJson = Schema.Struct({
  id: Schema.String,
  data: nullish(Schema.Struct({ text: nullish(Schema.String) })),
  user: nullish(ActorJson),
  dateCreated: Schema.String,
});
export type NoteJson = typeof NoteJson.Type;

export const IssuesResponse = Schema.fromJsonString(Schema.Array(IssueJson));
export const IssueResponse = Schema.fromJsonString(IssueJson);
export const NotesResponse = Schema.fromJsonString(Schema.Array(NoteJson));
export const NoteCreatedResponse = Schema.fromJsonString(Schema.Struct({ id: Schema.String }));
export const ShortIdResponse = Schema.fromJsonString(Schema.Struct({ groupId: Schema.String }));
export const ProjectResponse = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, slug: Schema.String }),
);
export const OrganizationResponse = Schema.fromJsonString(Schema.Struct({ slug: Schema.String }));
/** The API index, which names the scopes of the token that asked. */
export const IndexResponse = Schema.fromJsonString(
  Schema.Struct({ auth: nullish(Schema.Struct({ scopes: nullish(Schema.Array(Schema.String)) })) }),
);
export const UsersResponse = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ user: nullish(ActorJson) })),
);

const PRIORITIES: Readonly<Record<string, WorkPriority>> = {
  high: "high",
  medium: "medium",
  low: "low",
};
const STATUS_NAMES: Readonly<Record<string, string>> = {
  unresolved: "Unresolved",
  resolved: "Resolved",
  ignored: "Archived",
};

const isItemId = Schema.is(WorkItemId);

/** The item id of a short ID, upper-cased; undefined for one Work's ids cannot spell. */
export const itemIdOf = (shortId: string): WorkItemId | undefined => {
  const id = shortId.trim().toUpperCase();
  return isItemId(id) ? id : undefined;
};

const timestamp = (value: string | null | undefined): string | null =>
  value === null || value === undefined
    ? null
    : Option.match(DateTime.make(value), { onNone: () => null, onSome: DateTime.formatIso });

const count = (value: number | string | null | undefined): number => {
  const parsed = Math.trunc(Number(value ?? 0));
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
};

/** A person without their address: Sentry names a member who set no name by their email. */
export const toPerson = (actor: typeof ActorJson.Type | null | undefined): WorkPerson | null => {
  if (actor === null || actor === undefined || actor.id === null || actor.id === undefined) {
    return null;
  }
  const name = (actor.name ?? "").trim();
  const label = name.includes("@") ? name.slice(0, name.indexOf("@")) : name;
  return { id: `${actor.type ?? "user"}:${actor.id}`, label: label.length > 0 ? label : "Unknown" };
};

export const toSummary = (sourceId: WorkSourceId, issue: IssueJson): WorkItemSummary => {
  const key = issue.shortId.trim().toUpperCase();
  const status = issue.status ?? "";
  const title = scrubText(issue.title ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const assignee = toPerson(issue.assignedTo);
  const culprit = scrubText(issue.culprit ?? "").trim();
  const firstSeen = timestamp(issue.firstSeen);
  return {
    ref: { sourceId, itemId: WorkItemId.make(key) },
    kind: "sentry",
    key,
    title: title.length === 0 ? key : title.slice(0, 512),
    status: fromSentryStatus(status),
    nativeStatus: status.length === 0 ? null : { id: status, name: STATUS_NAMES[status] ?? status },
    blocked: false,
    priority: PRIORITIES[issue.priority ?? ""] ?? null,
    labels: [],
    assignee,
    parent: null,
    blockedBy: [],
    url: issue.permalink?.startsWith("https://") === true ? issue.permalink : null,
    nativeId: issue.id,
    updatedAt: timestamp(issue.lastSeen),
    ...(firstSeen === null ? {} : { createdAt: firstSeen }),
    // Only what a write can change: a new event must not make a status change stale.
    revision: `${status}/${issue.substatus ?? ""}/${assignee?.id ?? ""}`,
    invalid: null,
    sentry: {
      culprit: culprit.length === 0 ? null : culprit,
      level: issue.level ?? "error",
      events: count(issue.count),
      users: count(issue.userCount),
      firstSeen,
    },
  };
};

export const noteText = (note: NoteJson): string => note.data?.text ?? "";

export const toComment = (note: NoteJson): WorkComment => ({
  id: note.id,
  author: toPerson(note.user),
  body: truncateText(noteText(note), COMMENT_MAX_CHARS).text,
  createdAt: timestamp(note.dateCreated) ?? note.dateCreated,
  updatedAt: null,
});

/** The named changes that would move the issue from the status it has. */
const transitionsFrom = (status: string): ReadonlyArray<WorkTransition> =>
  SENTRY_TRANSITIONS.filter(({ write }) => write.status !== status).map(({ id, name, write }) => ({
    id,
    name,
    to: fromSentryStatus(write.status),
    toName: STATUS_NAMES[write.status] ?? write.status,
    requiresFields: false,
  }));

export const toDetail = (input: {
  readonly sourceId: WorkSourceId;
  readonly issue: IssueJson;
  readonly event: EventJson | undefined;
  /** Newest first, as Sentry lists them. */
  readonly notes: ReadonlyArray<NoteJson>;
  readonly notesTruncated: boolean;
  readonly stripPathPrefix: string | undefined;
}): WorkSourceItemDetail => {
  const summary = toSummary(input.sourceId, input.issue);
  const body = renderEventBody(input.event, { stripPathPrefix: input.stripPathPrefix });
  const bounded = truncateText(body, BODY_MAX_CHARS);
  const shown = input.notes.toReversed().slice(-COMMENTS_MAX).map(toComment);
  return {
    ...summary,
    body: bounded.text,
    bodyTruncated: bounded.truncated,
    bodyFidelity: "exact",
    // From the whole body: the cut one cannot see a change past the cut.
    scopeFingerprint: workItemContentFingerprint({
      kind: "sentry",
      title: summary.title,
      body,
      bodyTruncated: false,
      bodyFidelity: "exact",
    }),
    comments: shown,
    commentsTruncated: input.notesTruncated || input.notes.length > shown.length,
    children: [],
    blocking: [],
    transitions: transitionsFrom(input.issue.status ?? ""),
  };
};
