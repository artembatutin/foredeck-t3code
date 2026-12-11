import type {
  WorkItemSummary,
  WorkListQuery,
  WorkSourceConfig,
} from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  type WorkDomainError,
  WorkForbidden,
  WorkInvalid,
  WorkItemNotFound,
  WorkStale,
  WorkUnavailable,
  WorkUnsupported,
} from "../../errors.ts";
import {
  SENTRY_TRANSITIONS,
  SENTRY_WRITABLE_STATUSES,
  type SentryStatusWrite,
  toSentryStatus,
  workStatusWorkflow,
} from "../../model/status.ts";
import type { WorkSourceAdapter, WorkSourceRuntime } from "../WorkSourceAdapter.ts";
import { EventJson } from "./eventBody.ts";
import * as SentryApi from "./SentryApi.ts";
import {
  IndexResponse,
  IssueResponse,
  IssuesResponse,
  itemIdOf,
  NoteCreatedResponse,
  NotesResponse,
  noteText,
  OrganizationResponse,
  ProjectResponse,
  ShortIdResponse,
  toComment,
  toDetail,
  toPerson,
  toSummary,
  UsersResponse,
} from "./sentryJson.ts";

type SentryConfig = Extract<WorkSourceConfig, { readonly kind: "sentry" }>;

const LIST_PAGE_MAX = 100;
const SNAPSHOT_BATCH = 50;
/** Pages of notes a lookup reads before it stops claiming the note is absent. */
const NOTE_PAGES_MAX = 20;
const PEOPLE_MAX = 20;
/** Short IDs remembered with their issue ids before the memory starts over. */
const ISSUE_IDS_MAX = 10_000;
const SLUG = /^[a-z0-9][a-z0-9_-]*$/;
/** A status term of an issue search, which a list's own status filter replaces. */
const IS_STATUS = /(^|\s)!?is:(?:unresolved|resolved|ignored|archived)(?=\s|$)/gi;

const READ_SCOPES = ["org:read", "project:read", "event:read"] as const;
const WRITE_SCOPE = "event:write";
const SCOPE_LEVELS = ["read", "write", "admin"];

/** Whether a token's scopes grant `scope`, itself or through a stronger one of its family. */
const grants = (scopes: ReadonlyArray<string>, scope: string): boolean => {
  const [family, level] = scope.split(":");
  return SCOPE_LEVELS.slice(SCOPE_LEVELS.indexOf(level!)).some((stronger) =>
    scopes.includes(`${family}:${stronger}`),
  );
};

const decodeIssues = Schema.decodeEffect(IssuesResponse);
const decodeIssue = Schema.decodeEffect(IssueResponse);
const decodeNotes = Schema.decodeEffect(NotesResponse);
const decodeNoteCreated = Schema.decodeEffect(NoteCreatedResponse);
const decodeShortId = Schema.decodeEffect(ShortIdResponse);
const decodeProject = Schema.decodeEffect(ProjectResponse);
const decodeOrganization = Schema.decodeEffect(OrganizationResponse);
const decodeUsers = Schema.decodeEffect(UsersResponse);
const decodeIndex = Schema.decodeUnknownOption(IndexResponse);
const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(EventJson));

const unexpected = () => new WorkUnavailable({ detail: "Sentry answered in an unexpected shape." });

const configOf = (runtime: Pick<WorkSourceRuntime, "config">): SentryConfig => {
  if (runtime.config.kind !== "sentry") throw new Error("A Sentry source needs a Sentry config.");
  return runtime.config;
};

const originOf = (config: SentryConfig) => {
  const site = SentryApi.sentrySiteOrigin(config.baseUrl);
  return "origin" in site ? site.origin : config.baseUrl;
};

const hostOf = (config: SentryConfig) => {
  try {
    return new URL(originOf(config)).host.toLowerCase();
  } catch {
    return config.baseUrl.trim().toLowerCase();
  }
};

const organizationOf = (config: SentryConfig) => config.organization.trim().toLowerCase();
const projectsOf = (config: SentryConfig) => [
  ...new Set(config.projects.map((slug) => slug.trim().toLowerCase())),
];

const sentryIdentity = (config: SentryConfig) =>
  `${hostOf(config)}/${organizationOf(config)}/${projectsOf(config).toSorted().join(",")}`;

/**
 * The issue search for a list and the statuses left to filter here. A list's statuses replace the
 * configured query's own `is:` terms; Sentry's search takes one status, so several are read
 * without a status term and filtered once mapped.
 */
const listSearch = (
  config: SentryConfig,
  query: WorkListQuery,
): { readonly query: string; readonly empty: boolean } => {
  const requested = query.statuses ?? [];
  // Sentry has no search term for a status this build does not know (`reprocessing`, which is
  // transient), so asking for `unknown` adds none and the open statuses keep their `is:` term.
  const states = [
    ...new Set(
      requested.flatMap((status) =>
        status === "unknown" ? [] : (toSentryStatus(status)?.status ?? []),
      ),
    ),
  ];
  // Sentry issues carry no labels and no in-progress state, so neither filter matches any.
  if ((query.labels ?? []).length > 0 || (requested.length > 0 && states.length === 0)) {
    return { query: "", empty: true };
  }
  const terms = [
    requested.length === 0 ? config.query.trim() : config.query.replace(IS_STATUS, "$1").trim(),
    ...(states.length === 1 ? [`is:${states[0]}`] : []),
    ...(query.assignee === "me" ? ["assigned:me"] : []),
    (query.search ?? "").replace(/[\r\n]+/g, " ").trim(),
  ];
  return { query: terms.filter((term) => term.length > 0).join(" "), empty: false };
};

export type SentrySourceOptions = SentryApi.SentryApiOptions;

/** Sentry issues of one organization's projects, through an auth token stored on the server. */
export const make = Effect.fn("SentrySource.make")(function* (options: SentrySourceOptions = {}) {
  const api = yield* SentryApi.make(options);
  /** Numeric project ids by site, organization and slug: the issue list filters by id. */
  const projectIds = new Map<string, string>();
  /** Issue ids by site, organization and short ID: every issue endpoint takes the id. */
  const issueIds = new Map<string, string>();

  const call = (
    runtime: WorkSourceRuntime,
    request: Omit<SentryApi.SentryRequest, "interactive">,
  ) =>
    api.request(configOf(runtime).baseUrl, runtime.secret, {
      ...request,
      interactive: runtime.interactive,
    });

  const organizationPath = (config: SentryConfig) =>
    `/api/0/organizations/${encodeURIComponent(organizationOf(config))}`;
  const scopeKey = (config: SentryConfig, name: string) =>
    `${originOf(config)}\0${organizationOf(config)}\0${name}`;

  const rememberIssue = (config: SentryConfig, shortId: string, issueId: string) => {
    if (issueIds.size >= ISSUE_IDS_MAX) issueIds.clear();
    issueIds.set(scopeKey(config, shortId.trim().toUpperCase()), issueId);
  };

  const projectIdsOf = Effect.fn("SentrySource.projectIds")(function* (runtime: WorkSourceRuntime) {
    const config = configOf(runtime);
    return yield* Effect.forEach(projectsOf(config), (slug) => {
      const known = projectIds.get(scopeKey(config, slug));
      if (known !== undefined) return Effect.succeed(known);
      return call(runtime, {
        operation: "sentry.project",
        kind: "read",
        path: `/api/0/projects/${encodeURIComponent(organizationOf(config))}/${encodeURIComponent(slug)}/`,
      }).pipe(
        Effect.flatMap((response) =>
          decodeProject(response.body).pipe(Effect.mapError(unexpected)),
        ),
        Effect.map((project) => {
          projectIds.set(scopeKey(config, slug), project.id);
          return project.id;
        }),
      );
    });
  });

  const issueIdOf = Effect.fn("SentrySource.issueId")(function* (
    runtime: WorkSourceRuntime,
    itemId: string,
  ) {
    const config = configOf(runtime);
    const shortId = itemIdOf(itemId);
    if (shortId === undefined) return yield* new WorkItemNotFound({ itemId });
    const known = issueIds.get(scopeKey(config, shortId));
    if (known !== undefined) return { shortId, issueId: known };
    const response = yield* call(runtime, {
      operation: "sentry.shortId",
      kind: "read",
      path: `${organizationPath(config)}/shortids/${encodeURIComponent(shortId)}/`,
      itemId: shortId,
    });
    const { groupId } = yield* decodeShortId(response.body).pipe(Effect.mapError(unexpected));
    rememberIssue(config, shortId, groupId);
    return { shortId, issueId: groupId };
  });

  const issuePath = (config: SentryConfig, issueId: string) =>
    `${organizationPath(config)}/issues/${encodeURIComponent(issueId)}/`;

  /**
   * The issue a short ID names, when it is one of the source's projects: the token behind a
   * source may read every project of its organization.
   */
  const readIssue = Effect.fn("SentrySource.readIssue")(function* (
    runtime: WorkSourceRuntime,
    itemId: string,
  ) {
    const config = configOf(runtime);
    const { shortId, issueId } = yield* issueIdOf(runtime, itemId);
    const response = yield* call(runtime, {
      operation: "sentry.issue",
      kind: "read",
      path: issuePath(config, issueId),
      itemId: shortId,
    });
    const issue = yield* decodeIssue(response.body).pipe(Effect.mapError(unexpected));
    const project = (issue.project?.slug ?? "").toLowerCase();
    if (issue.shortId.trim().toUpperCase() !== shortId || !projectsOf(config).includes(project)) {
      return yield* new WorkItemNotFound({
        itemId: shortId,
        detail: "It is not an issue of this source's projects.",
      });
    }
    return { issue, issueId, shortId };
  });

  const notesPage = (
    runtime: WorkSourceRuntime,
    issueId: string,
    shortId: string,
    cursor: string | undefined,
  ) =>
    call(runtime, {
      operation: "sentry.notes",
      kind: "read",
      path: `${issuePath(configOf(runtime), issueId)}comments/`,
      ...(cursor === undefined ? {} : { query: { cursor } }),
      itemId: shortId,
    }).pipe(
      Effect.flatMap((response) =>
        decodeNotes(response.body).pipe(
          Effect.mapError(unexpected),
          Effect.map((notes) => ({ notes, nextCursor: response.nextCursor })),
        ),
      ),
    );

  /** None when Sentry kept the issue longer than its events, or sent one Work cannot decode. */
  const latestEvent = (
    runtime: WorkSourceRuntime,
    issueId: string,
    shortId: string,
  ): Effect.Effect<EventJson | undefined, WorkDomainError> => {
    const config = configOf(runtime);
    return call(runtime, {
      operation: "sentry.latestEvent",
      kind: "read",
      path: `${issuePath(config, issueId)}events/latest/`,
      ...(config.environment === undefined ? {} : { query: { environment: config.environment } }),
      itemId: shortId,
    }).pipe(
      Effect.map((response) => Option.getOrUndefined(decodeEvent(response.body))),
      Effect.catchTags({ WorkItemNotFound: () => Effect.undefined }),
    );
  };

  const detail = Effect.fn("SentrySource.detail")(function* (
    runtime: WorkSourceRuntime,
    itemId: string,
  ) {
    const config = configOf(runtime);
    const { issue, issueId, shortId } = yield* readIssue(runtime, itemId);
    const [event, notes] = yield* Effect.all(
      [latestEvent(runtime, issueId, shortId), notesPage(runtime, issueId, shortId, undefined)],
      { concurrency: 2 },
    );
    return toDetail({
      sourceId: runtime.sourceId,
      issue,
      event,
      notes: notes.notes,
      notesTruncated: notes.nextCursor !== undefined,
      stripPathPrefix: config.stripPathPrefix,
    });
  });

  const summary = (runtime: WorkSourceRuntime, itemId: string) =>
    readIssue(runtime, itemId).pipe(Effect.map(({ issue }) => toSummary(runtime.sourceId, issue)));

  const update = Effect.fn("SentrySource.update")(function* (
    runtime: WorkSourceRuntime,
    itemId: string,
    expectedRevision: string | undefined,
    body: Readonly<Record<string, unknown>>,
  ) {
    const { issue, issueId, shortId } = yield* readIssue(runtime, itemId);
    const current = toSummary(runtime.sourceId, issue);
    if (expectedRevision !== undefined && current.revision !== expectedRevision) {
      return yield* new WorkStale({ itemId: shortId, current });
    }
    const write = (payload: Readonly<Record<string, unknown>>) =>
      call(runtime, {
        operation: "sentry.update",
        kind: "write",
        method: "PUT",
        path: issuePath(configOf(runtime), issueId),
        body: payload,
        itemId: shortId,
      });
    yield* write(body).pipe(
      Effect.catchTags({
        // Sentry refuses "next release" for a project that never had a release; resolved it is.
        WorkInvalid: (error) =>
          "statusDetails" in body ? write({ status: body["status"] }) : Effect.fail(error),
      }),
    );
    return yield* summary(runtime, shortId);
  });

  const adapter: WorkSourceAdapter = {
    kind: "sentry",
    postsThreadResults: true,
    capabilities: {
      create: false,
      statuses: SENTRY_WRITABLE_STATUSES,
      fields: ["assignee"],
      comments: "add",
      transitions: true,
      people: true,
      closeOnMerge: true,
    },
    identity: (config) => (config.kind === "sentry" ? sentryIdentity(config) : ""),
    test: Effect.fn("SentrySource.test")(function* ({ config, secret }) {
      if (config.kind !== "sentry") {
        return yield* new WorkInvalid({ detail: "Not a Sentry source." });
      }
      const organization = organizationOf(config);
      const projects = projectsOf(config);
      const badSlug = [organization, ...projects].find((slug) => !SLUG.test(slug));
      if (badSlug !== undefined) {
        return yield* new WorkInvalid({
          detail: `Enter Sentry slugs as they appear in its URLs; "${badSlug}" is not one.`,
        });
      }
      const request = (input: Omit<SentryApi.SentryRequest, "interactive" | "kind">) =>
        api.request(config.baseUrl, secret, { ...input, kind: "read", interactive: true });
      // A site that does not name the token's scopes is checked by the reads below alone.
      const scopes = yield* request({ operation: "sentry.index", path: "/api/0/" }).pipe(
        Effect.map(
          (response) => Option.getOrUndefined(decodeIndex(response.body))?.auth?.scopes ?? null,
        ),
        Effect.catchTags({ WorkInvalid: () => Effect.succeed(null) }),
      );
      const missing = scopes === null ? [] : READ_SCOPES.filter((scope) => !grants(scopes, scope));
      if (missing.length > 0) {
        return yield* new WorkForbidden({
          detail: `The Sentry token lacks the ${missing.join(", ")} scope${missing.length === 1 ? "" : "s"}. Work needs ${READ_SCOPES.join(", ")} to read, and ${WRITE_SCOPE} to change issues.`,
        });
      }
      yield* request({
        operation: "sentry.organization",
        path: `/api/0/organizations/${encodeURIComponent(organization)}/`,
      }).pipe(
        Effect.catchTags({
          WorkInvalid: () =>
            Effect.fail(
              new WorkInvalid({
                detail: `Sentry at ${hostOf(config)} has no organization "${organization}" this token can read. An organization on another region uses that region's URL.`,
              }),
            ),
        }),
        Effect.flatMap((response) =>
          decodeOrganization(response.body).pipe(Effect.mapError(unexpected)),
        ),
      );
      for (const slug of projects) {
        yield* request({
          operation: "sentry.project",
          path: `/api/0/projects/${encodeURIComponent(organization)}/${encodeURIComponent(slug)}/`,
        }).pipe(
          Effect.catchTags({
            WorkInvalid: () =>
              Effect.fail(
                new WorkInvalid({
                  detail: `Sentry has no project "${slug}" in ${organization} this token can read.`,
                }),
              ),
          }),
          Effect.flatMap((response) =>
            decodeProject(response.body).pipe(Effect.mapError(unexpected)),
          ),
        );
      }
      return {
        identity: sentryIdentity(config),
        ...(scopes !== null && !grants(scopes, WRITE_SCOPE)
          ? {
              message: `Read-only: the token lacks the ${WRITE_SCOPE} scope, so Sentry will refuse status changes, assignments and notes.`,
            }
          : {}),
      };
    }),
    workflow: () => Effect.succeed(workStatusWorkflow(["todo", "done", "cancelled"])),
    prepare: () => Effect.void,
    list: Effect.fn("SentrySource.list")(function* (runtime, query) {
      const config = configOf(runtime);
      const search = listSearch(config, query);
      if (search.empty) return { items: [], nextCursor: null, stale: false };
      const response = yield* call(runtime, {
        operation: "sentry.issues",
        kind: "read",
        path: `${organizationPath(config)}/issues/`,
        query: {
          project: yield* projectIdsOf(runtime),
          query: search.query,
          sort: "date",
          collapse: "stats",
          limit: String(Math.min(query.limit, LIST_PAGE_MAX)),
          ...(config.environment === undefined ? {} : { environment: config.environment }),
          ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        },
      });
      const issues = yield* decodeIssues(response.body).pipe(Effect.mapError(unexpected));
      const statuses = query.statuses ?? [];
      const items = issues.flatMap((issue) => {
        if (itemIdOf(issue.shortId) === undefined) return [];
        rememberIssue(config, issue.shortId, issue.id);
        const item = toSummary(runtime.sourceId, issue);
        // Several statuses are searched without a status term; the page's cursor is kept even
        // when none of its issues match.
        return statuses.length === 0 || statuses.some((status) => status === item.status)
          ? [item]
          : [];
      });
      const next = response.nextCursor ?? null;
      // A cursor that does not move would page forever; stop instead.
      return { items, nextCursor: next === query.cursor ? null : next, stale: false };
    }),
    get: detail,
    people: Effect.fn("SentrySource.people")(function* (runtime, query) {
      const response = yield* call(runtime, {
        operation: "sentry.users",
        kind: "read",
        path: `${organizationPath(configOf(runtime))}/users/`,
        query: { project: yield* projectIdsOf(runtime) },
      });
      const users = yield* decodeUsers(response.body).pipe(Effect.mapError(unexpected));
      const wanted = query.query.trim().toLowerCase();
      return users
        .flatMap(({ user }) => {
          const person = toPerson(user);
          if (person === null) return [];
          const name = user?.name?.trim() ?? "";
          return [name.includes("@") ? { ...person, detail: name } : person];
        })
        .filter((person) => person.label.toLowerCase().includes(wanted))
        .slice(0, PEOPLE_MAX);
    }),
    create: () =>
      Effect.fail(
        new WorkUnsupported({ detail: "Sentry issues come from events, not from Work." }),
      ),
    update: (runtime, patch) =>
      patch.assignee === undefined ||
      Object.keys(patch).some(
        (name) => name !== "ref" && name !== "expectedRevision" && name !== "assignee",
      )
        ? Effect.fail(
            new WorkUnsupported({
              detail: "Work changes a Sentry issue's assignee and status only.",
            }),
          )
        : update(runtime, patch.ref.itemId, patch.expectedRevision, {
            assignedTo: patch.assignee ?? "",
          }),
    setStatus: Effect.fn("SentrySource.setStatus")(function* (runtime, input) {
      const write: SentryStatusWrite | undefined =
        input.transitionId !== undefined
          ? SENTRY_TRANSITIONS.find((transition) => transition.id === input.transitionId)?.write
          : input.status === undefined
            ? undefined
            : toSentryStatus(input.status);
      if (write === undefined) {
        return yield* input.transitionId !== undefined
          ? new WorkInvalid({ detail: "That is not a change Sentry offers for an issue." })
          : new WorkUnsupported({ detail: "Sentry issues have no in-progress status." });
      }
      return yield* update(runtime, input.ref.itemId, input.expectedRevision, { ...write });
    }),
    comment: Effect.fn("SentrySource.comment")(function* (runtime, itemId, body) {
      const { issueId, shortId } = yield* readIssue(runtime, itemId);
      const response = yield* call(runtime, {
        operation: "sentry.note",
        kind: "write",
        method: "POST",
        path: `${issuePath(configOf(runtime), issueId)}comments/`,
        body: { text: body },
        itemId: shortId,
      });
      const created = yield* decodeNoteCreated(response.body).pipe(Effect.mapError(unexpected));
      return { commentId: created.id };
    }),
    findComment: Effect.fn("SentrySource.findComment")(function* (runtime, itemId, text) {
      const { issueId, shortId } = yield* readIssue(runtime, itemId);
      let cursor: string | undefined;
      for (let page = 0; page < NOTE_PAGES_MAX; page += 1) {
        const read = yield* notesPage(runtime, issueId, shortId, cursor);
        const found = read.notes.find((note) => noteText(note).includes(text));
        if (found !== undefined) return Option.some(toComment(found));
        if (read.nextCursor === undefined || read.nextCursor === cursor) return Option.none();
        cursor = read.nextCursor;
      }
      return yield* new WorkUnavailable({
        detail: "This Sentry issue has more notes than Work reads to look for one.",
      });
    }),
    snapshots: Effect.fn("SentrySource.snapshots")(function* (runtime, itemIds) {
      const config = configOf(runtime);
      // An item that no longer resolves is simply absent.
      const ids = (yield* Effect.forEach(itemIds, (itemId) =>
        issueIdOf(runtime, itemId).pipe(
          Effect.map(({ issueId }) => [issueId]),
          Effect.catchTags({ WorkItemNotFound: () => Effect.succeed([]) }),
        ),
      )).flat();
      const wanted = new Set(itemIds.map((itemId) => itemId.toUpperCase()));
      const summaries: Array<WorkItemSummary> = [];
      const project = ids.length === 0 ? [] : yield* projectIdsOf(runtime);
      for (let index = 0; index < ids.length; index += SNAPSHOT_BATCH) {
        const response = yield* call(runtime, {
          operation: "sentry.issues",
          kind: "read",
          path: `${organizationPath(config)}/issues/`,
          query: { project, group: ids.slice(index, index + SNAPSHOT_BATCH), collapse: "stats" },
        });
        const issues = yield* decodeIssues(response.body).pipe(Effect.mapError(unexpected));
        summaries.push(
          ...issues
            .map((issue) => toSummary(runtime.sourceId, issue))
            .filter((item) => wanted.has(item.ref.itemId)),
        );
      }
      return summaries;
    }),
  };
  return adapter;
});
