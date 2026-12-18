import {
  WORK_JIRA_MOVE_MOMENTS,
  type WorkItemSummary,
  type WorkLabelsPatch,
  type WorkSourceConfig,
  type WorkWorkflowStatus,
  workJiraMoveStatus,
} from "@t3tools/contracts/fd/work-management";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  type WorkDomainError,
  WorkConflict,
  WorkForbidden,
  WorkInvalid,
  WorkItemNotFound,
  WorkStale,
  WorkUnauthenticated,
  WorkUnavailable,
  WorkUnsupported,
} from "../../errors.ts";
import { AGENT_BODY_MAX_CHARS, truncateText } from "../../model/bounds.ts";
import {
  fromJiraStatusCategory,
  JIRA_WRITABLE_STATUSES,
  jiraCategoryFor,
  workflowOrder,
} from "../../model/status.ts";
import type {
  WorkSourceAdapter,
  WorkSourceItemDetail,
  WorkSourceRuntime,
} from "../WorkSourceAdapter.ts";
import { adfToMarkdown, markdownToAdf } from "./adf.ts";
import {
  confluenceUrl,
  documentsOf,
  type IssueLinks,
  PageResponse,
  pageIdOf,
  RemoteLinksResponse,
} from "./confluence.ts";
import * as JiraApi from "./JiraApi.ts";
import {
  BLOCKS_LINK_TYPE,
  blockerLinksOf,
  CommentCreatedResponse,
  CommentResponse,
  COMMENTS_PAGE_SIZE,
  CommentsResponse,
  CreatedResponse,
  CreateFieldsResponse,
  IssueLinkTypesResponse,
  IssueResponse,
  IssueTypesResponse,
  MyselfResponse,
  PRIORITY_NAMES,
  PrioritySearchResponse,
  jiraPriorityLevel,
  ProjectResponse,
  ProjectStatusesResponse,
  SEARCH_FIELDS,
  SearchResponse,
  ServerInfoResponse,
  commentText,
  toComment,
  toCommentsPage,
  toDetail,
  toParentBody,
  toSummary,
  toTimeTotals,
  toTimeTracking,
  toTransition,
  toVersion,
  TransitionsResponse,
  UsersResponse,
  IssueCountResponse,
  VersionResponse,
  VersionsResponse,
  WorklogCreatedResponse,
  type WorklogPageJson,
  WorklogsResponse,
} from "./jiraJson.ts";
import {
  childrenJql,
  JIRA_ISSUE_KEY,
  JIRA_PROJECT_KEY,
  keysJql,
  listJql,
  normalizeIssueKey,
  versionJql,
} from "./jql.ts";

type JiraConfig = Extract<WorkSourceConfig, { readonly kind: "jira" }>;

/** Writes to issues recently written are named in searches so Jira's index catches up. */
const RECONCILE_WINDOW_MS = 2 * 60_000;
const SNAPSHOT_BATCH = 50;
/** Comments per page of a lookup, the most a comment page returns. */
const COMMENTS_PAGE = 100;
/** Walks a lookup starts before it gives up on comments that keep changing under it. */
const COMMENT_WALKS = 3;
const PREFERRED_TYPES = ["task", "story"];
const CHILDREN_MAX = 50;
/** The most work logs an issue's totals per person count, read as one page where the site allows. */
const WORKLOGS_READ_MAX = 1000;
const WORKLOGS_PAGES_MAX = 10;
const CHILD_TYPES_MAX = 12;
/** `WorkSourceTypes` carries at most this many. */
const CREATABLE_TYPES_MAX = 100;
/** A work log write that leaves the remaining estimate as it is. */
const LEAVE_ESTIMATE = { adjustEstimate: "leave" };
/** Fields one create-metadata page lists; Jira's own cap. */
const CREATE_FIELDS_MAX = 200;

const decodeSearch = Schema.decodeEffect(SearchResponse);
const decodeIssue = Schema.decodeEffect(IssueResponse);
const decodeComments = Schema.decodeEffect(CommentsResponse);
const decodeComment = Schema.decodeEffect(CommentResponse);

const commentPath = (key: string, commentId: string) =>
  `/rest/api/3/issue/${encodeURIComponent(key)}/comment/${encodeURIComponent(commentId)}`;
const decodeTransitions = Schema.decodeEffect(TransitionsResponse);
const decodeUsers = Schema.decodeEffect(UsersResponse);
const decodeCreated = Schema.decodeEffect(CreatedResponse);
const decodeCommentCreated = Schema.decodeEffect(CommentCreatedResponse);
const decodeIssueTypes = Schema.decodeEffect(IssueTypesResponse);
const decodeCreateFields = Schema.decodeEffect(CreateFieldsResponse);
const decodeIssueLinkTypes = Schema.decodeEffect(IssueLinkTypesResponse);
const decodeMyself = Schema.decodeEffect(MyselfResponse);
const decodeProject = Schema.decodeEffect(ProjectResponse);
const decodePrioritySearch = Schema.decodeEffect(PrioritySearchResponse);
const decodeProjectStatuses = Schema.decodeEffect(ProjectStatusesResponse);
const decodeServerInfo = Schema.decodeEffect(ServerInfoResponse);
const decodeRemoteLinks = Schema.decodeEffect(RemoteLinksResponse);
const decodePage = Schema.decodeEffect(PageResponse);
const decodeWorklogs = Schema.decodeEffect(WorklogsResponse);
const decodeWorklogCreated = Schema.decodeEffect(WorklogCreatedResponse);
const decodeVersions = Schema.decodeEffect(VersionsResponse);
const decodeVersion = Schema.decodeEffect(VersionResponse);
const decodeIssueCount = Schema.decodeEffect(IssueCountResponse);
/** Version names a refusal lists, so an agent can pick one without another call. */
const VERSION_NAMES_SHOWN = 50;
const decodeAdf = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** `2026-12-10T14:03:00.000Z` as Jira takes a work log's start: `2026-12-10T14:03:00.000+0000`. */
const jiraStarted = (iso: string) =>
  DateTime.formatIso(DateTime.makeUnsafe(iso)).replace("Z", "+0000");

const unexpected = () => new WorkUnavailable({ detail: "Jira answered in an unexpected shape." });

const configOf = (runtime: Pick<WorkSourceRuntime, "config">): JiraConfig => {
  if (runtime.config.kind !== "jira") throw new Error("A Jira source needs a Jira config.");
  return runtime.config;
};

const originOf = (config: JiraConfig) => {
  const site = JiraApi.jiraSiteOrigin(config.siteUrl);
  return "origin" in site ? site.origin : config.siteUrl;
};

const jiraIdentity = (config: JiraConfig) =>
  `${new URL(originOf(config)).host.toLowerCase()}/${config.projectKey.trim().toUpperCase()}`;

/**
 * A new issue's labels: its own, then the source's label unless it already names it or names
 * the label of another source of the same Jira project, whose repository the issue is then for.
 */
const labelsField = (
  labels: ReadonlyArray<string> | undefined,
  sourceLabel: string | undefined,
  repositories: WorkSourceRuntime["repositories"],
): { readonly labels?: ReadonlyArray<string> } => {
  if (!sourceLabel) return labels === undefined ? {} : { labels };
  const own = labels ?? [];
  const elsewhere = (repositories ?? []).some(
    (repository) => repository.label !== sourceLabel && own.includes(repository.label),
  );
  return { labels: elsewhere || own.includes(sourceLabel) ? own : [...own, sourceLabel] };
};

/** Whether an upper-cased issue key belongs to the source's project. */
const inProject = (config: JiraConfig, key: string) =>
  JIRA_ISSUE_KEY.test(key) && key.startsWith(`${config.projectKey.trim().toUpperCase()}-`);

/**
 * The upper-cased key of an issue of the source's project. A source reads and writes only its
 * own project, however the item was named: the token behind it may reach every project.
 */
const projectIssueKey = (
  runtime: Pick<WorkSourceRuntime, "config">,
  itemId: string,
): Effect.Effect<string, WorkItemNotFound> => {
  const config = configOf(runtime);
  const key = normalizeIssueKey(itemId);
  return inProject(config, key)
    ? Effect.succeed(key)
    : Effect.fail(
        new WorkItemNotFound({
          itemId: key,
          detail: `It is not an issue of the ${config.projectKey.trim().toUpperCase()} project.`,
        }),
      );
};

/**
 * The upper-cased blockers named, once each. A blocker is an issue of the source's project; one
 * already linked from elsewhere may stay, so an issue's own blocker list can be saved back.
 */
const blockerKeys = (
  config: JiraConfig,
  blockedBy: ReadonlyArray<string>,
  self?: string,
  linked: ReadonlySet<string> = new Set(),
): Effect.Effect<ReadonlyArray<string>, WorkInvalid> => {
  const keys = [...new Set(blockedBy.map(normalizeIssueKey))];
  const outside = keys.filter((key) => !linked.has(key) && !inProject(config, key));
  if (outside.length > 0) {
    return Effect.fail(
      new WorkInvalid({
        detail: `Blockers must be issues of the ${config.projectKey.trim().toUpperCase()} project: ${outside.join(", ")}.`,
      }),
    );
  }
  if (self !== undefined && keys.includes(self)) {
    return Effect.fail(new WorkInvalid({ detail: "An issue cannot block itself." }));
  }
  return Effect.succeed(keys);
};

/** The issue a search names: a key of the source's project in any case, or only its number. */
const searchedKey = (config: JiraConfig, search: string | undefined): string | null => {
  const text = search?.trim() ?? "";
  const key = /^\d+$/.test(text)
    ? `${config.projectKey.trim().toUpperCase()}-${text}`
    : normalizeIssueKey(text);
  return inProject(config, key) ? key : null;
};

export type JiraSourceOptions = JiraApi.JiraApiOptions;

/** Jira Cloud issues of one project, through an unscoped API token stored on the server. */
export const make = Effect.fn("JiraSource.make")(function* (options: JiraSourceOptions = {}) {
  const api = yield* JiraApi.make(options);
  const issueLocks = new Map<string, Semaphore.Semaphore>();
  /** Issue ids written recently per source, named in searches until the index has them. */
  const recentWrites = new Map<string, Map<string, number>>();

  const credentialOf = (runtime: Pick<WorkSourceRuntime, "config" | "secret">) =>
    runtime.secret === undefined
      ? undefined
      : { email: configOf(runtime).email, token: runtime.secret };

  const call = (runtime: WorkSourceRuntime, request: Omit<JiraApi.JiraRequest, "interactive">) =>
    api.request(configOf(runtime).siteUrl, credentialOf(runtime), {
      ...request,
      interactive: runtime.interactive,
    });

  const remember = (runtime: WorkSourceRuntime, issueId: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const writes = recentWrites.get(runtime.sourceId) ?? new Map<string, number>();
        writes.set(issueId, now);
        recentWrites.set(runtime.sourceId, writes);
      }),
    );

  const reconcileIds = (runtime: WorkSourceRuntime) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const writes = recentWrites.get(runtime.sourceId);
        if (writes === undefined) return [];
        for (const [id, at] of writes) if (now - at > RECONCILE_WINDOW_MS) writes.delete(id);
        return [...writes.keys()].map(Number).filter(Number.isSafeInteger);
      }),
    );

  /**
   * Writes to one issue run one at a time; the transport spaces each of their requests. The
   * lock is per site and issue, not per source: two sources over one Jira project write the
   * same issues.
   */
  const issueWrite = <A>(
    runtime: WorkSourceRuntime,
    key: string,
    effect: Effect.Effect<A, WorkDomainError>,
  ) =>
    Effect.suspend(() => {
      const lockKey = `${originOf(configOf(runtime))}\0${key}`;
      let lock = issueLocks.get(lockKey);
      if (lock === undefined) {
        lock = Semaphore.makeUnsafe(1);
        issueLocks.set(lockKey, lock);
      }
      return lock.withPermits(1)(effect);
    });

  const readIssue = (runtime: WorkSourceRuntime, key: string, expand?: string, fields = "") =>
    call(runtime, {
      operation: "jira.issue",
      kind: "read",
      path: `/rest/api/3/issue/${encodeURIComponent(key)}`,
      query: {
        fields: `*navigable,-comment${fields}`,
        ...(expand === undefined ? {} : { expand }),
      },
      itemId: key,
    }).pipe(
      Effect.flatMap((response) => decodeIssue(response.body).pipe(Effect.mapError(unexpected))),
      // Jira answers an old key with the issue it now names, which may have moved project.
      Effect.filterOrFail(
        (issue) => inProject(configOf(runtime), normalizeIssueKey(issue.key)),
        (issue) =>
          new WorkItemNotFound({
            itemId: key,
            detail: `It moved to ${normalizeIssueKey(issue.key)}, outside this project.`,
          }),
      ),
    );

  const detail = Effect.fn("JiraSource.detail")(function* (
    runtime: WorkSourceRuntime,
    itemId: string,
  ) {
    const key = yield* projectIssueKey(runtime, itemId);
    // Jira leaves `timetracking` out of an issue whose project does not track time.
    const issue = yield* readIssue(runtime, key, "transitions", ",timetracking,worklog");
    const config = configOf(runtime);
    const tracking = issue.fields.timetracking;
    const [comments, found, time] = yield* Effect.all(
      [
        call(runtime, {
          operation: "jira.comments",
          kind: "read",
          path: `/rest/api/3/issue/${encodeURIComponent(key)}/comment`,
          query: { maxResults: String(COMMENTS_PAGE_SIZE), orderBy: "-created" },
          itemId: key,
        }).pipe(
          Effect.flatMap((response) =>
            decodeComments(response.body).pipe(Effect.mapError(unexpected)),
          ),
        ),
        // An epic's stories are not in its `subtasks` field. The sub-tasks still show without it.
        search(
          runtime,
          childrenJql(config.projectKey.toUpperCase(), key, config.label),
          CHILDREN_MAX,
          undefined,
        ).pipe(
          Effect.map((result) =>
            result.issues.filter((child) => inProject(config, normalizeIssueKey(child.key))),
          ),
          Effect.orElseSucceed(() => []),
        ),
        tracking === null || tracking === undefined
          ? Effect.undefined
          : allWorklogs(runtime, key, issue.fields.worklog).pipe(
              Effect.flatMap((page) =>
                (page.worklogs.length === 0
                  ? Effect.undefined
                  : myAccountId(runtime).pipe(Effect.orElseSucceed(() => undefined))
                ).pipe(Effect.map((me) => toTimeTracking(tracking, page, me))),
              ),
            ),
      ],
      { concurrency: "unbounded" },
    );
    const me =
      comments.comments.length === 0
        ? undefined
        : yield* myAccountId(runtime).pipe(Effect.orElseSucceed(() => undefined));
    const read = toDetail(
      runtime.sourceId,
      originOf(config),
      issue,
      comments,
      found,
      CHILDREN_MAX,
      me,
    );
    return time === undefined ? read : { ...read, time };
  });

  /**
   * How a log written or deleted on the issue moves its remaining estimate: Jira's own adjustment,
   * except on an issue with no estimate of either kind, which it would otherwise give one.
   */
  const estimateAdjustment = (runtime: WorkSourceRuntime, key: string) =>
    readIssue(runtime, key, undefined, ",timetracking").pipe(
      Effect.map((issue): Record<string, string> => {
        const tracking = issue.fields.timetracking;
        return tracking?.originalEstimate === undefined && tracking?.remainingEstimate === undefined
          ? LEAVE_ESTIMATE
          : {};
      }),
    );

  const readWorklogs = (runtime: WorkSourceRuntime, key: string, startAt: number) =>
    call(runtime, {
      operation: "jira.worklogs",
      kind: "read",
      path: `/rest/api/3/issue/${encodeURIComponent(key)}/worklog`,
      query: { startAt: String(startAt), maxResults: String(WORKLOGS_READ_MAX) },
      itemId: key,
    }).pipe(
      Effect.flatMap((response) => decodeWorklogs(response.body).pipe(Effect.mapError(unexpected))),
    );

  /**
   * The issue's logs, for its totals per person: the issue's own field when it holds them all,
   * otherwise the latest `WORKLOGS_READ_MAX` from the work log endpoint, which lists them oldest
   * first. A `total` above the logs read says the rest were left out.
   */
  const allWorklogs = Effect.fn("JiraSource.allWorklogs")(function* (
    runtime: WorkSourceRuntime,
    key: string,
    field: WorklogPageJson | null | undefined,
  ) {
    const first =
      field === null || field === undefined ? yield* readWorklogs(runtime, key, 0) : field;
    const total = first.total ?? first.worklogs.length;
    if (total <= first.worklogs.length) return first;
    let startAt = Math.max(0, total - WORKLOGS_READ_MAX);
    let worklogs = (first.startAt ?? 0) === startAt ? [...first.worklogs] : [];
    for (let pages = 0; pages < WORKLOGS_PAGES_MAX && startAt + worklogs.length < total; pages++) {
      const page = yield* readWorklogs(runtime, key, startAt + worklogs.length);
      if (page.worklogs.length === 0) break;
      worklogs.push(...page.worklogs);
      // A site may cap its pages below the size asked for. When its first page shows the pages
      // left cannot reach the newest log, read the newest they can instead, so the count stays
      // the latest logs.
      const reach = page.worklogs.length * (WORKLOGS_PAGES_MAX - pages - 1);
      if (pages === 0 && total - (startAt + worklogs.length) > reach) {
        startAt = total - reach;
        worklogs = [];
      }
    }
    return { startAt, total, worklogs };
  });

  /** The account a source signs in as, read once per site and email. */
  const accounts = new Map<string, string>();
  const myAccountId = (runtime: WorkSourceRuntime) => {
    const config = configOf(runtime);
    const cacheKey = `${originOf(config)}\0${config.email}`;
    const known = accounts.get(cacheKey);
    if (known !== undefined) return Effect.succeed(known);
    return call(runtime, {
      operation: "jira.myself",
      kind: "read",
      path: "/rest/api/3/myself",
    }).pipe(
      Effect.flatMap((response) => decodeMyself(response.body).pipe(Effect.mapError(unexpected))),
      Effect.map((myself) => {
        accounts.set(cacheKey, myself.accountId);
        return myself.accountId;
      }),
    );
  };

  /**
   * The one read that leaves the source's project: exactly the key Jira returned as the item's
   * parent, never a key the caller names. Nothing writes through it.
   */
  const readParent = Effect.fn("JiraSource.readParent")(function* (
    runtime: WorkSourceRuntime,
    itemId: string,
  ) {
    const key = yield* projectIssueKey(runtime, itemId);
    const issue = yield* readIssue(runtime, key);
    const parent = issue.fields.parent;
    if (parent === null || parent === undefined) return null;
    const parentKey = normalizeIssueKey(parent.key);
    if (!JIRA_ISSUE_KEY.test(parentKey)) {
      return { unreadable: `Jira named the parent ${parentKey}, which is not an issue key.` };
    }
    return yield* call(runtime, {
      operation: "jira.issue",
      kind: "read",
      path: `/rest/api/3/issue/${encodeURIComponent(parentKey)}`,
      query: { fields: "description" },
      itemId: parentKey,
    }).pipe(
      Effect.flatMap((response) => decodeIssue(response.body).pipe(Effect.mapError(unexpected))),
      Effect.map(toParentBody),
      Effect.catchTags({
        WorkItemNotFound: () =>
          Effect.succeed({
            unreadable: `Jira found no issue ${parentKey} this account can see; it may be deleted or hidden.`,
          }),
        WorkForbidden: () =>
          Effect.succeed({ unreadable: `Jira does not let this account read ${parentKey}.` }),
      }),
    );
  });

  const remoteLinks = (runtime: WorkSourceRuntime, key: string) =>
    call(runtime, {
      operation: "jira.remoteLinks",
      kind: "read",
      path: `/rest/api/3/issue/${encodeURIComponent(key)}/remotelink`,
      itemId: key,
    }).pipe(
      Effect.flatMap((response) =>
        decodeRemoteLinks(response.body).pipe(Effect.mapError(unexpected)),
      ),
    );

  /** The item's description and remote links, and the key Jira names as its parent. */
  const ownLinks = Effect.fn("JiraSource.ownLinks")(function* (
    runtime: WorkSourceRuntime,
    key: string,
  ) {
    const [issue, links] = yield* Effect.all([readIssue(runtime, key), remoteLinks(runtime, key)], {
      concurrency: "unbounded",
    });
    const parent = issue.fields.parent?.key;
    const own: IssueLinks = { description: issue.fields.description ?? null, remoteLinks: links };
    return { links: own, parent: parent === undefined ? undefined : normalizeIssueKey(parent) };
  });

  /**
   * The parent's links, read by exactly the key Jira named as `readParent` does; none when this
   * account cannot read it.
   */
  const parentLinks = (
    runtime: WorkSourceRuntime,
    parentKey: string | undefined,
  ): Effect.Effect<IssueLinks | undefined, WorkDomainError> =>
    parentKey === undefined || !JIRA_ISSUE_KEY.test(parentKey)
      ? Effect.undefined
      : Effect.all(
          [
            call(runtime, {
              operation: "jira.issue",
              kind: "read",
              path: `/rest/api/3/issue/${encodeURIComponent(parentKey)}`,
              query: { fields: "description" },
              itemId: parentKey,
            }).pipe(
              Effect.flatMap((response) =>
                decodeIssue(response.body).pipe(Effect.mapError(unexpected)),
              ),
            ),
            remoteLinks(runtime, parentKey),
          ],
          { concurrency: "unbounded" },
        ).pipe(
          Effect.map(([issue, links]) => ({
            description: issue.fields.description ?? null,
            remoteLinks: links,
          })),
          Effect.catchTags({
            WorkItemNotFound: () => Effect.undefined,
            WorkForbidden: () => Effect.undefined,
          }),
        );

  const documents = Effect.fn("JiraSource.documents")(function* (
    runtime: WorkSourceRuntime,
    itemId: string,
    options: { readonly withParent: boolean },
  ) {
    const key = yield* projectIssueKey(runtime, itemId);
    const own = yield* ownLinks(runtime, key);
    const parent = options.withParent ? yield* parentLinks(runtime, own.parent) : undefined;
    return documentsOf(originOf(configOf(runtime)), own.links, parent);
  });

  /**
   * One cut of a Confluence page the item lists now. The URL is checked before any request and
   * only its page id is used; the page's own site path is never followed.
   */
  const readDocument = Effect.fn("JiraSource.readDocument")(function* (
    runtime: WorkSourceRuntime,
    itemId: string,
    input: { readonly url: string; readonly part: number },
  ) {
    const key = yield* projectIssueKey(runtime, itemId);
    const origin = originOf(configOf(runtime));
    const target = confluenceUrl(origin, input.url);
    if (target === undefined) {
      return yield* new WorkInvalid({
        detail: `Work reads only Confluence pages of ${origin}, under /wiki/.`,
      });
    }
    const pageId = pageIdOf(target);
    if (pageId === undefined) {
      return yield* new WorkInvalid({
        detail: "That link names no page id; pass the page's full URL, with /pages/<id> in it.",
      });
    }
    if (!Number.isSafeInteger(input.part) || input.part < 1) {
      return yield* new WorkInvalid({ detail: "A part is a whole number from 1." });
    }
    const named = (list: ReturnType<typeof documentsOf>) =>
      list.find((document) => pageIdOf(new URL(document.url)) === pageId);
    const own = yield* ownLinks(runtime, key);
    const listed =
      named(documentsOf(origin, own.links)) ??
      named(documentsOf(origin, own.links, yield* parentLinks(runtime, own.parent)));
    if (listed === undefined) {
      return yield* new WorkInvalid({
        detail: `${key} does not link to that page now; list its pages with work_read withDocuments.`,
      });
    }
    const page = `Confluence page "${listed.title}" (${listed.url})`;
    const cannotRead = () =>
      Effect.fail(new WorkForbidden({ detail: `The Jira API token cannot read the ${page}.` }));
    const response = yield* call(runtime, {
      operation: "confluence.page",
      kind: "read",
      path: `/wiki/api/v2/pages/${pageId}`,
      query: { "body-format": "atlas_doc_format" },
    }).pipe(
      // A refusal concerns this page only, never the source's credential as a whole.
      Effect.catchTags({
        WorkUnauthenticated: cannotRead,
        WorkForbidden: cannotRead,
        // Confluence answers 404 for a page the account may not view as for a missing one.
        WorkInvalid: () =>
          Effect.fail(
            new WorkInvalid({
              detail: `Confluence found no ${page} that the Jira API token can read.`,
            }),
          ),
      }),
    );
    const read = yield* decodePage(response.body).pipe(Effect.mapError(unexpected));
    const value = read.body?.atlas_doc_format?.value;
    const document = value === undefined ? Option.some(null) : decodeAdf(value);
    if (Option.isNone(document)) return yield* unexpected();
    let rest = adfToMarkdown(document.value, { document: true, siteOrigin: origin }).markdown;
    let cut = truncateText(rest, AGENT_BODY_MAX_CHARS);
    for (let at = 1; at < input.part; at += 1) {
      if (!cut.truncated) {
        return yield* new WorkInvalid({
          detail: `The page has ${at} part${at === 1 ? "" : "s"}.`,
        });
      }
      rest = rest.slice(cut.text.length);
      cut = truncateText(rest, AGENT_BODY_MAX_CHARS);
    }
    return {
      title: read.title,
      url: listed.url,
      body: cut.text,
      part: input.part,
      truncated: cut.truncated,
    };
  });

  const summary = (runtime: WorkSourceRuntime, key: string) =>
    readIssue(runtime, key).pipe(
      Effect.map((issue) => toSummary(runtime.sourceId, originOf(configOf(runtime)), issue)),
    );

  const checkRevision = (runtime: WorkSourceRuntime, key: string, expected: string | undefined) =>
    expected === undefined
      ? Effect.void
      : summary(runtime, key).pipe(
          Effect.flatMap((current) =>
            current.revision === expected
              ? Effect.void
              : Effect.fail(new WorkStale({ itemId: key, current })),
          ),
        );

  const search = Effect.fn("JiraSource.search")(function* (
    runtime: WorkSourceRuntime,
    jql: string,
    limit: number,
    cursor: string | undefined,
  ) {
    const reconcileIssues = yield* reconcileIds(runtime);
    const response = yield* call(runtime, {
      operation: "jira.search",
      kind: "read",
      method: "POST",
      path: "/rest/api/3/search/jql",
      body: {
        jql,
        fields: SEARCH_FIELDS,
        maxResults: limit,
        ...(cursor === undefined ? {} : { nextPageToken: cursor }),
        ...(reconcileIssues.length === 0 ? {} : { reconcileIssues }),
      },
    }).pipe(
      Effect.catchTags({
        // An expired page token is a bad request; the client restarts from the first page.
        WorkInvalid: (error) =>
          cursor === undefined
            ? Effect.fail(error)
            : Effect.fail(new WorkInvalid({ detail: "This page expired; reload the list." })),
      }),
    );
    return yield* decodeSearch(response.body).pipe(Effect.mapError(unexpected));
  });

  const people = Effect.fn("JiraSource.people")(function* (
    runtime: WorkSourceRuntime,
    query: string,
    itemId?: string,
  ) {
    const issueKey = itemId === undefined ? undefined : yield* projectIssueKey(runtime, itemId);
    const response = yield* call(runtime, {
      operation: "jira.assignable",
      kind: "read",
      path: "/rest/api/3/user/assignable/search",
      query: {
        query,
        maxResults: "20",
        ...(issueKey === undefined
          ? { project: configOf(runtime).projectKey.toUpperCase() }
          : { issueKey }),
      },
    });
    const users = yield* decodeUsers(response.body).pipe(Effect.mapError(unexpected));
    return users.map((user) => {
      const detail = user.emailAddress?.trim();
      const avatarUrl = user.avatarUrls?.["24x24"];
      return {
        id: user.accountId,
        label: user.displayName ?? user.accountId,
        ...(detail ? { detail } : {}),
        ...(avatarUrl ? { avatarUrl } : {}),
      };
    });
  });

  /** The issue types the source's project creates, from its create metadata. */
  const creatableTypes = Effect.fn("JiraSource.creatableTypes")(function* (
    runtime: WorkSourceRuntime,
  ) {
    const response = yield* call(runtime, {
      operation: "jira.createmeta",
      kind: "read",
      path: `/rest/api/3/issue/createmeta/${encodeURIComponent(configOf(runtime).projectKey.toUpperCase())}/issuetypes`,
    });
    const types = yield* decodeIssueTypes(response.body).pipe(Effect.mapError(unexpected));
    return types.issueTypes ?? types.values ?? [];
  });

  /**
   * The creatable types one level below `type`: an epic's standard types, a standard issue's
   * sub-task types. Undefined when the project does not create `type` itself. The estimate check
   * asks for each type's create fields in turn, without reading the list again, and stops at the
   * first type that takes time tracking.
   */
  const childTypes = Effect.fn("JiraSource.childTypes")(function* (
    runtime: WorkSourceRuntime,
    type: { readonly id: string; readonly name: string },
    parent: string,
  ) {
    const creatable = yield* creatableTypes(runtime);
    const level = (entry: (typeof creatable)[number]) =>
      entry.hierarchyLevel ?? (entry.subtask === true ? -1 : 0);
    const own =
      creatable.find((entry) => entry.id === type.id) ??
      creatable.find((entry) => entry.name.toLowerCase() === type.name.toLowerCase());
    if (own === undefined) return undefined;
    const below = level(own) - 1;
    const types = creatable
      .filter((entry) => level(entry) === below)
      .map((entry) => entry.name)
      .slice(0, CHILD_TYPES_MAX);
    const takesEstimate = Effect.gen(function* () {
      for (const name of types) {
        const issueType = yield* issueTypeIn(creatable, { type: name, parent });
        if (yield* tracksTime(runtime, issueType)) return true;
      }
      return false;
    });
    return { types, takesEstimate };
  });

  /** The project's Task, else Story, else its first type that is not a sub-task. */
  const defaultType = <T extends { readonly name: string; readonly subtask?: boolean | undefined }>(
    creatable: ReadonlyArray<T>,
  ) => {
    const all = creatable.filter((type) => type.subtask !== true);
    return (
      PREFERRED_TYPES.map((name) => all.find((type) => type.name.toLowerCase() === name)).find(
        (type) => type !== undefined,
      ) ?? all[0]
    );
  };

  /**
   * The type a create posts: the creatable type named, compared without case, else the project's
   * Task, else Story, else its first type that is not a sub-task. A sub-task type needs a parent.
   */
  const issueTypeIn = Effect.fn("JiraSource.issueTypeIn")(function* (
    creatable: ReadonlyArray<{
      readonly id: string;
      readonly name: string;
      readonly subtask?: boolean | undefined;
    }>,
    input: { readonly type?: string | undefined; readonly parent?: string | undefined },
  ) {
    if (input.type !== undefined) {
      const wanted = input.type.trim().toLowerCase();
      const named = creatable.find((type) => type.name.toLowerCase() === wanted);
      if (named === undefined) {
        const names = creatable.map((type) => type.name);
        return yield* new WorkInvalid({
          detail:
            names.length === 0
              ? `This Jira project offers no issue type named ${input.type}.`
              : `This Jira project offers no issue type named ${input.type}; choose one of: ${names.join(", ")}.`,
        });
      }
      if (named.subtask === true && input.parent === undefined) {
        return yield* new WorkInvalid({
          detail: `A ${named.name} is a sub-task type and needs a parent.`,
        });
      }
      return named.id;
    }
    const preferred = defaultType(creatable);
    if (preferred === undefined) {
      return yield* new WorkUnsupported({
        detail: "This Jira project offers no issue type to create.",
      });
    }
    return preferred.id;
  });

  const issueTypeFor = Effect.fn("JiraSource.issueTypeFor")(function* (
    runtime: WorkSourceRuntime,
    input: { readonly type?: string | undefined; readonly parent?: string | undefined },
  ) {
    return yield* issueTypeIn(yield* creatableTypes(runtime), input);
  });

  /** Whether a create of the issue type takes time tracking, from its create fields. */
  const tracksTime = Effect.fn("JiraSource.tracksTime")(function* (
    runtime: WorkSourceRuntime,
    issueType: string,
  ) {
    const response = yield* call(runtime, {
      operation: "jira.createmeta.fields",
      kind: "read",
      path: `/rest/api/3/issue/createmeta/${encodeURIComponent(configOf(runtime).projectKey.toUpperCase())}/issuetypes/${encodeURIComponent(issueType)}`,
      query: { maxResults: String(CREATE_FIELDS_MAX) },
    });
    const fields = yield* decodeCreateFields(response.body).pipe(Effect.mapError(unexpected));
    return (fields.fields ?? fields.values ?? []).some((field) => field.fieldId === "timetracking");
  });

  /** Whether a create of the type the input names, or of the default one, takes time tracking. */
  const estimates = Effect.fn("JiraSource.estimates")(function* (
    runtime: WorkSourceRuntime,
    input: { readonly type?: string | undefined; readonly parent?: string | undefined },
  ) {
    return yield* tracksTime(runtime, yield* issueTypeFor(runtime, input));
  });

  /** Applies the unique transition reaching a status, or answers with the choices. */
  const transitionTo = Effect.fn("JiraSource.transitionTo")(function* (
    runtime: WorkSourceRuntime,
    key: string,
    input: { status?: string; transitionId?: string; comment?: string },
  ) {
    const response = yield* call(runtime, {
      operation: "jira.transitions",
      kind: "read",
      path: `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`,
      query: { expand: "transitions.fields" },
      itemId: key,
    });
    const { transitions } = yield* decodeTransitions(response.body).pipe(
      Effect.mapError(unexpected),
    );
    const chosen =
      input.transitionId !== undefined
        ? transitions.find((transition) => transition.id === input.transitionId)
        : undefined;
    let transition = chosen;
    if (input.transitionId !== undefined && chosen === undefined) {
      return yield* new WorkInvalid({
        detail: "That transition is not available for this issue now.",
      });
    }
    if (transition === undefined) {
      if (input.status === "cancelled") {
        return yield* new WorkUnsupported({
          detail: "Choose the Jira transition that cancels this issue.",
        });
      }
      const category = jiraCategoryFor(input.status as Parameters<typeof jiraCategoryFor>[0]);
      const candidates = transitions.filter((entry) => entry.to?.statusCategory?.key === category);
      if (candidates.length === 0) {
        return yield* new WorkUnsupported({
          detail: "No Jira transition reaches that status from here.",
        });
      }
      if (candidates.length > 1) {
        return yield* new WorkConflict({
          detail: "Several Jira transitions reach that status; choose one.",
          candidates: candidates.map(toTransition),
        });
      }
      transition = candidates[0]!;
    }
    const offered = toTransition(transition);
    if (offered.requiresFields && !(offered.needsComment === true && input.comment !== undefined)) {
      return yield* new WorkUnsupported({
        detail: `The ${transition.name} transition needs fields Work cannot fill; use Jira.`,
      });
    }
    const resolutionField = transition.fields?.resolution;
    const resolutions = resolutionField?.allowedValues ?? [];
    const resolution =
      resolutionField === undefined
        ? undefined
        : (resolutions.find((value) => value.name === "Done") ?? resolutions[0]);
    yield* call(runtime, {
      operation: "jira.transition",
      kind: "write",
      method: "POST",
      path: `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`,
      body: {
        transition: { id: transition.id },
        ...(input.comment === undefined
          ? {}
          : { update: { comment: [{ add: { body: markdownToAdf(input.comment) } }] } }),
        ...(resolution === undefined
          ? {}
          : {
              fields: {
                resolution:
                  resolution.id !== undefined ? { id: resolution.id } : { name: resolution.name },
              },
            }),
      },
      itemId: key,
    });
  });

  const requireBlocksType = (runtime: WorkSourceRuntime) =>
    call(runtime, {
      operation: "jira.linkTypes",
      kind: "read",
      path: "/rest/api/3/issueLinkType",
    }).pipe(
      Effect.flatMap((response) =>
        decodeIssueLinkTypes(response.body).pipe(Effect.mapError(unexpected)),
      ),
      Effect.filterOrFail(
        ({ issueLinkTypes }) => issueLinkTypes.some((type) => type.name === BLOCKS_LINK_TYPE),
        () =>
          new WorkUnsupported({
            detail: `This Jira site has no "${BLOCKS_LINK_TYPE}" issue link type, so Work cannot set blockers.`,
          }),
      ),
    );

  /** The blocker is the link's inward issue, as `blockerLinksOf` reads it back. */
  const linkBlocker = (runtime: WorkSourceRuntime, key: string, blocker: string) =>
    call(runtime, {
      operation: "jira.link",
      kind: "write",
      method: "POST",
      path: "/rest/api/3/issueLink",
      body: {
        type: { name: BLOCKS_LINK_TYPE },
        inwardIssue: { key: blocker },
        outwardIssue: { key },
      },
      itemId: key,
    }).pipe(
      Effect.catchTags({
        WorkItemNotFound: () =>
          Effect.fail(new WorkInvalid({ detail: `Jira could not find ${blocker} to link.` })),
      }),
    );

  const unlink = (runtime: WorkSourceRuntime, key: string, linkId: string) =>
    call(runtime, {
      operation: "jira.unlink",
      kind: "write",
      method: "DELETE",
      path: `/rest/api/3/issueLink/${encodeURIComponent(linkId)}`,
      itemId: key,
    }).pipe(
      // A link someone already removed is the outcome asked for.
      Effect.catchTags({ WorkItemNotFound: () => Effect.void }),
    );

  /**
   * What replacing an issue's blockers writes: links to unlisted blockers to delete and listed
   * ones to add. Links to done issues are not blockers any more and stay as history.
   */
  const planBlockers = Effect.fn("JiraSource.planBlockers")(function* (
    runtime: WorkSourceRuntime,
    key: string,
    blockedBy: ReadonlyArray<string>,
  ) {
    const issue = yield* readIssue(runtime, key);
    const existing = blockerLinksOf(issue.fields);
    const linked = new Set(existing.map((link) => link.key));
    const wanted = yield* blockerKeys(configOf(runtime), blockedBy, key, linked);
    const add = wanted.filter((blocker) => !linked.has(blocker));
    const remove: Array<string> = [];
    for (const link of existing) {
      if (link.done || wanted.includes(link.key)) continue;
      if (link.id === undefined) return yield* unexpected();
      remove.push(link.id);
    }
    if (add.length > 0) yield* requireBlocksType(runtime);
    return { add, remove };
  });

  const projectPath = (runtime: WorkSourceRuntime) =>
    `/rest/api/3/project/${encodeURIComponent(configOf(runtime).projectKey.trim().toUpperCase())}`;

  const versions = (runtime: WorkSourceRuntime) =>
    call(runtime, {
      operation: "jira.versions",
      kind: "read",
      path: `${projectPath(runtime)}/versions`,
    }).pipe(
      Effect.flatMap((response) => decodeVersions(response.body).pipe(Effect.mapError(unexpected))),
      Effect.map((read) => read.map(toVersion)),
    );

  /**
   * The issue's `fixVersions` update for a patch by name: each name as the project spells it, or
   * a refusal naming the versions it has.
   */
  const planFixVersions = Effect.fn("JiraSource.planFixVersions")(function* (
    runtime: WorkSourceRuntime,
    patch: WorkLabelsPatch,
  ) {
    if (patch.add.length === 0 && patch.remove.length === 0) return [];
    const known = yield* versions(runtime);
    const named = (name: string) =>
      known.find((version) => version.name === name.trim()) ??
      known.find((version) => version.name.toLowerCase() === name.trim().toLowerCase());
    const unknown = [...patch.add, ...patch.remove].filter((name) => named(name) === undefined);
    if (unknown.length > 0) {
      const names = known.filter((version) => !version.archived).map((version) => version.name);
      const project = configOf(runtime).projectKey.trim().toUpperCase();
      const shown = names.slice(0, VERSION_NAMES_SHOWN).join(", ");
      return yield* new WorkInvalid({
        detail:
          names.length === 0
            ? `The ${project} project has no versions, so it has none named ${unknown.join(", ")}.`
            : `The ${project} project has no version named ${unknown.join(", ")}. Its versions: ${shown}${names.length > VERSION_NAMES_SHOWN ? ", …" : ""}.`,
      });
    }
    return [
      ...patch.add.map((name) => ({ add: { name: named(name)!.name } })),
      ...patch.remove.map((name) => ({ remove: { name: named(name)!.name } })),
    ];
  });

  const after = (runtime: WorkSourceRuntime, key: string) =>
    summary(runtime, key).pipe(Effect.tap((item) => remember(runtime, item.nativeId ?? "")));

  const adapter: WorkSourceAdapter = {
    kind: "jira",
    postsThreadResults: true,
    types: true,
    listsByParent: true,
    capabilities: {
      create: true,
      statuses: JIRA_WRITABLE_STATUSES,
      fields: [
        "title",
        "body",
        "priority",
        "labels",
        "assignee",
        "parent",
        "blockedBy",
        "fixVersions",
      ],
      comments: "add",
      transitions: true,
      people: true,
      assignToMe: true,
      closeOnMerge: true,
      filters: ["assignee", "type", "status", "version"],
      commentEdits: true,
    },
    identity: (config) => (config.kind === "jira" ? jiraIdentity(config) : ""),
    test: Effect.fn("JiraSource.test")(function* ({ config, secret }) {
      if (config.kind !== "jira") return yield* new WorkInvalid({ detail: "Not a Jira source." });
      const projectKey = config.projectKey.trim().toUpperCase();
      if (!JIRA_PROJECT_KEY.test(projectKey)) {
        return yield* new WorkInvalid({ detail: "Enter the Jira project key, such as PROJ." });
      }
      const credential = secret === undefined ? undefined : { email: config.email, token: secret };
      const request = (input: Omit<JiraApi.JiraRequest, "interactive">) =>
        api.request(config.siteUrl, credential, { ...input, interactive: true });
      yield* request({
        operation: "jira.myself",
        kind: "read",
        path: "/rest/api/3/myself",
      }).pipe(
        Effect.flatMap((response) => decodeMyself(response.body).pipe(Effect.mapError(unexpected))),
        // A rejected token here is most often a scoped one, which only works through the gateway.
        Effect.catchTags({
          WorkUnauthenticated: (error) =>
            Effect.fail(
              secret === undefined
                ? error
                : new WorkUnauthenticated({ detail: JiraApi.SCOPED_TOKEN_MESSAGE }),
            ),
        }),
      );
      const info = yield* request({
        operation: "jira.serverInfo",
        kind: "read",
        path: "/rest/api/3/serverInfo",
      }).pipe(
        Effect.flatMap((response) =>
          decodeServerInfo(response.body).pipe(Effect.mapError(unexpected)),
        ),
      );
      if (info.deploymentType !== undefined && info.deploymentType !== "Cloud") {
        return yield* new WorkUnsupported({ detail: "Only Jira Cloud sites are supported." });
      }
      yield* request({
        operation: "jira.project",
        kind: "read",
        path: `/rest/api/3/project/${encodeURIComponent(projectKey)}`,
      }).pipe(
        Effect.flatMap((response) =>
          decodeProject(response.body).pipe(Effect.mapError(unexpected)),
        ),
      );
      const named = WORK_JIRA_MOVE_MOMENTS.flatMap((moment) => {
        const status = workJiraMoveStatus(config, moment);
        return status === undefined ? [] : [status];
      });
      const listed = request({
        operation: "jira.projectStatuses",
        kind: "read",
        path: `/rest/api/3/project/${encodeURIComponent(projectKey)}/statuses`,
      }).pipe(
        Effect.flatMap((response) =>
          decodeProjectStatuses(response.body).pipe(Effect.mapError(unexpected)),
        ),
        Effect.map((types) => [
          ...new Set(types.flatMap((type) => (type.statuses ?? []).map((status) => status.name))),
        ]),
      );
      // Only the names a source moves to need the list; without any, an unreadable one is no fault.
      const statusNames =
        named.length === 0
          ? yield* listed.pipe(Effect.orElseSucceed(() => undefined))
          : yield* listed;
      const missing = named.filter(
        (name) =>
          !statusNames?.some((status) => status.toLowerCase() === name.trim().toLowerCase()),
      );
      if (missing.length > 0) {
        return yield* new WorkInvalid({
          detail: `This Jira project has no status named ${missing.join(", ")}.`,
        });
      }
      return {
        identity: jiraIdentity(config),
        ...(statusNames === undefined ? {} : { statusNames }),
      };
    }),
    workflow: Effect.fn("JiraSource.workflow")(function* (runtime) {
      const types = yield* call(runtime, {
        operation: "jira.projectStatuses",
        kind: "read",
        path: `/rest/api/3/project/${encodeURIComponent(configOf(runtime).projectKey.trim().toUpperCase())}/statuses`,
      }).pipe(
        Effect.flatMap((response) =>
          decodeProjectStatuses(response.body).pipe(Effect.mapError(unexpected)),
        ),
      );
      // Issue types share statuses; each is listed once, where it first appears.
      const statuses = new Map<string, WorkWorkflowStatus>();
      for (const status of types.flatMap((type) => type.statuses ?? [])) {
        const id = status.id ?? status.name;
        if (statuses.has(id)) continue;
        statuses.set(id, {
          id,
          name: status.name,
          status: fromJiraStatusCategory(status.statusCategory?.key ?? "", null),
        });
      }
      return workflowOrder([...statuses.values()]);
    }),
    priorities: Effect.fn("JiraSource.priorities")(function* (runtime) {
      const project = yield* call(runtime, {
        operation: "jira.project",
        kind: "read",
        path: projectPath(runtime),
      }).pipe(
        Effect.flatMap((response) =>
          decodeProject(response.body).pipe(Effect.mapError(unexpected)),
        ),
      );
      if (project.id === undefined) return yield* unexpected();
      const read = yield* call(runtime, {
        operation: "jira.priorities",
        kind: "read",
        path: "/rest/api/3/priority/search",
        query: { projectId: project.id, maxResults: "100" },
      }).pipe(
        Effect.flatMap((response) =>
          decodePrioritySearch(response.body).pipe(Effect.mapError(unexpected)),
        ),
      );
      const values = read.values ?? [];
      return values.map((priority, index) => ({
        id: priority.id,
        name: priority.name,
        level: jiraPriorityLevel(priority.name, { index, count: values.length }),
      }));
    }),
    prepare: () => Effect.void,
    list: Effect.fn("JiraSource.list")(function* (runtime, query) {
      const config = configOf(runtime);
      const named = query.cursor === undefined ? searchedKey(config, query.search) : null;
      const [result, direct] = yield* Effect.all(
        [
          search(
            runtime,
            listJql(config.projectKey.toUpperCase(), query, config.label),
            Math.min(query.limit, 50),
            query.cursor,
          ),
          // Jira's text search never matches a key, and `key = …` fails the whole search when
          // the issue is missing, so a named issue is read on its own and kept only if it exists.
          named === null ? Effect.succeedNone : Effect.option(summary(runtime, named)),
        ],
        { concurrency: "unbounded" },
      );
      // Done and Cancelled share Jira's done category. Filter after normalization, keeping
      // the remote page's cursor even when all its issues were excluded.
      const statuses = query.statuses;
      const found = Option.getOrUndefined(direct);
      // A key typed in the search is read on its own; it still has to carry the source's label.
      const first =
        found === undefined || !config.label || found.labels.includes(config.label)
          ? found
          : undefined;
      const matches = result.issues
        .map((issue) => toSummary(runtime.sourceId, originOf(config), issue))
        .filter(
          (item) =>
            item.key !== first?.key &&
            (statuses === undefined ||
              statuses.length === 0 ||
              statuses.some((status) => status === item.status)),
        );
      const items = first === undefined ? matches : [first, ...matches];
      const token = result.nextPageToken ?? null;
      // A token that does not move would page forever; stop instead.
      const nextCursor =
        result.isLast === true || token === null || token === query.cursor ? null : token;
      return { items, nextCursor, stale: false };
    }),
    get: detail,
    readParent,
    documents,
    readDocument,
    childTypes,
    estimates,
    creatableTypes: (runtime) =>
      creatableTypes(runtime).pipe(
        Effect.map((types) => {
          const fallback = defaultType(types);
          return {
            types: types
              .filter((type) => type.subtask !== true)
              .map((type) => type.name)
              .slice(0, CREATABLE_TYPES_MAX),
            ...(fallback === undefined ? {} : { defaultType: fallback.name }),
          };
        }),
      ),
    me: myAccountId,
    people: (runtime, query) => people(runtime, query.query, query.itemId),
    create: Effect.fn("JiraSource.create")(function* (runtime, input) {
      const config = configOf(runtime);
      const blockers = yield* blockerKeys(config, input.blockedBy ?? []);
      if (blockers.length > 0) yield* requireBlocksType(runtime);
      const issueType = yield* issueTypeFor(runtime, input);
      const response = yield* call(runtime, {
        operation: "jira.create",
        kind: "write",
        method: "POST",
        path: "/rest/api/3/issue",
        body: {
          fields: {
            project: { key: config.projectKey.toUpperCase() },
            issuetype: { id: issueType },
            summary: input.title,
            ...(input.body === undefined ? {} : { description: markdownToAdf(input.body) }),
            ...labelsField(input.labels, config.label, runtime.repositories),
            ...(input.priority === undefined
              ? {}
              : { priority: { name: PRIORITY_NAMES[input.priority] } }),
            ...(input.nativePriority === undefined
              ? {}
              : { priority: { id: input.nativePriority } }),
            ...(input.parent === undefined
              ? {}
              : { parent: { key: normalizeIssueKey(input.parent) } }),
            ...(input.assignee === undefined
              ? {}
              : { assignee: input.assignee === null ? null : { accountId: input.assignee } }),
            // Jira starts the remaining estimate from the original one.
            ...(input.estimate === undefined
              ? {}
              : { timetracking: { originalEstimate: input.estimate.trim() } }),
          },
        },
      });
      const created = yield* decodeCreated(response.body).pipe(Effect.mapError(unexpected));
      yield* remember(runtime, created.id);
      const key = normalizeIssueKey(created.key);
      // The issue exists now: a link that fails leaves it unblocked by that issue, which the
      // summary shows and the caller sets again, instead of failing the create.
      yield* issueWrite(
        runtime,
        key,
        Effect.forEach(
          blockers,
          (blocker) =>
            linkBlocker(runtime, key, blocker).pipe(
              Effect.catch((error) =>
                Effect.logWarning("work could not link a Jira blocker", { key, blocker, error }),
              ),
            ),
          { discard: true },
        ),
      );
      return yield* summary(runtime, key);
    }),
    update: (runtime, patch) => {
      const key = normalizeIssueKey(patch.ref.itemId);
      return issueWrite(
        runtime,
        key,
        Effect.gen(function* () {
          yield* projectIssueKey(runtime, key);
          const links =
            patch.blockedBy === undefined
              ? undefined
              : yield* planBlockers(runtime, key, patch.blockedBy);
          if (patch.body !== undefined) {
            const current = yield* detail(runtime, key);
            // A description Work shows only in part, or cannot write back as it reads, would
            // lose content on save.
            if (current.bodyFidelity === "lossy" || current.bodyTruncated) {
              return yield* new WorkUnsupported({
                detail: "This description has content Work cannot show; edit it in Jira.",
              });
            }
            if (
              patch.expectedRevision !== undefined &&
              current.revision !== patch.expectedRevision
            ) {
              return yield* new WorkStale({ itemId: key, current: summaryOf(current) });
            }
          } else {
            yield* checkRevision(runtime, key, patch.expectedRevision);
          }
          const fields = {
            ...(patch.title === undefined ? {} : { summary: patch.title }),
            ...(patch.body === undefined ? {} : { description: markdownToAdf(patch.body) }),
            ...(patch.priority === undefined
              ? {}
              : {
                  priority:
                    patch.priority === null ? null : { name: PRIORITY_NAMES[patch.priority] },
                }),
            ...(patch.nativePriority === undefined
              ? {}
              : { priority: patch.nativePriority === null ? null : { id: patch.nativePriority } }),
            ...(patch.parent === undefined
              ? {}
              : {
                  parent: patch.parent === null ? null : { key: normalizeIssueKey(patch.parent) },
                }),
          };
          const labels =
            patch.labels === undefined
              ? []
              : [
                  ...patch.labels.add.map((label) => ({ add: label })),
                  ...patch.labels.remove.map((label) => ({ remove: label })),
                ];
          const fixVersions =
            patch.fixVersions === undefined
              ? []
              : yield* planFixVersions(runtime, patch.fixVersions);
          const update = {
            ...(labels.length === 0 ? {} : { labels }),
            ...(fixVersions.length === 0 ? {} : { fixVersions }),
          };
          if (Object.keys(fields).length > 0 || Object.keys(update).length > 0) {
            yield* call(runtime, {
              operation: "jira.update",
              kind: "write",
              method: "PUT",
              path: `/rest/api/3/issue/${encodeURIComponent(key)}`,
              body: {
                ...(Object.keys(fields).length === 0 ? {} : { fields }),
                ...(Object.keys(update).length === 0 ? {} : { update }),
              },
              itemId: key,
            });
          }
          if (patch.assignee !== undefined) {
            yield* call(runtime, {
              operation: "jira.assign",
              kind: "write",
              method: "PUT",
              path: `/rest/api/3/issue/${encodeURIComponent(key)}/assignee`,
              body: { accountId: patch.assignee },
              itemId: key,
            });
          }
          for (const linkId of links?.remove ?? []) yield* unlink(runtime, key, linkId);
          for (const blocker of links?.add ?? []) yield* linkBlocker(runtime, key, blocker);
          return yield* after(runtime, key);
        }),
      );
    },
    setStatus: (runtime, input) => {
      const key = normalizeIssueKey(input.ref.itemId);
      return issueWrite(
        runtime,
        key,
        Effect.gen(function* () {
          yield* projectIssueKey(runtime, key);
          yield* checkRevision(runtime, key, input.expectedRevision);
          yield* transitionTo(runtime, key, {
            ...(input.status === undefined ? {} : { status: input.status }),
            ...(input.transitionId === undefined ? {} : { transitionId: input.transitionId }),
            ...(input.comment === undefined ? {} : { comment: input.comment }),
          });
          return yield* after(runtime, key);
        }),
      );
    },
    comment: (runtime, itemId, body, _actor, mentions = []) => {
      const key = normalizeIssueKey(itemId);
      return issueWrite(
        runtime,
        key,
        projectIssueKey(runtime, key).pipe(
          Effect.andThen(
            call(runtime, {
              operation: "jira.comment",
              kind: "write",
              method: "POST",
              path: `/rest/api/3/issue/${encodeURIComponent(key)}/comment`,
              body: { body: markdownToAdf(body, mentions) },
              itemId: key,
            }).pipe(
              Effect.flatMap((response) =>
                decodeCommentCreated(response.body).pipe(Effect.mapError(unexpected)),
              ),
              Effect.map((created) => ({ commentId: created.id })),
            ),
          ),
        ),
      );
    },
    commentsPage: Effect.fn("JiraSource.commentsPage")(function* (runtime, itemId, cursor) {
      const startAt = /^\d{1,9}$/.test(cursor) ? Number(cursor) : undefined;
      if (startAt === undefined) {
        return yield* new WorkInvalid({ detail: "That is not a Jira comment cursor." });
      }
      const key = yield* projectIssueKey(runtime, itemId);
      const page = yield* call(runtime, {
        operation: "jira.comments",
        kind: "read",
        path: `/rest/api/3/issue/${encodeURIComponent(key)}/comment`,
        query: {
          startAt: String(startAt),
          maxResults: String(COMMENTS_PAGE_SIZE),
          orderBy: "-created",
        },
        itemId: key,
      }).pipe(
        Effect.flatMap((response) =>
          decodeComments(response.body).pipe(Effect.mapError(unexpected)),
        ),
      );
      const me =
        page.comments.length === 0
          ? undefined
          : yield* myAccountId(runtime).pipe(Effect.orElseSucceed(() => undefined));
      // Comments posted since the first page shift these offsets, so a page may repeat one.
      const read = toCommentsPage(page, startAt, me);
      return read.cursor === undefined
        ? { comments: read.comments }
        : { comments: read.comments, cursor: read.cursor };
    }),
    readComment: Effect.fn("JiraSource.readComment")(function* (runtime, itemId, commentId) {
      const key = yield* projectIssueKey(runtime, itemId);
      const [response, me] = yield* Effect.all(
        [
          call(runtime, {
            operation: "jira.comment.read",
            kind: "read",
            path: commentPath(key, commentId),
            itemId: key,
          }),
          myAccountId(runtime),
        ],
        { concurrency: "unbounded" },
      );
      return toComment(yield* decodeComment(response.body).pipe(Effect.mapError(unexpected)), me);
    }),
    editComment: (runtime, itemId, commentId, body, mentions = []) => {
      const key = normalizeIssueKey(itemId);
      return issueWrite(
        runtime,
        key,
        projectIssueKey(runtime, key).pipe(
          Effect.andThen(
            call(runtime, {
              operation: "jira.comment.edit",
              kind: "write",
              method: "PUT",
              path: commentPath(key, commentId),
              body: { body: markdownToAdf(body, mentions) },
              itemId: key,
            }),
          ),
          Effect.asVoid,
        ),
      );
    },
    deleteComment: (runtime, itemId, commentId) => {
      const key = normalizeIssueKey(itemId);
      return issueWrite(
        runtime,
        key,
        projectIssueKey(runtime, key).pipe(
          Effect.andThen(
            call(runtime, {
              operation: "jira.comment.delete",
              kind: "write",
              method: "DELETE",
              path: commentPath(key, commentId),
              itemId: key,
            }),
          ),
          Effect.asVoid,
        ),
      );
    },
    logTime: (runtime, itemId, input) => {
      const key = normalizeIssueKey(itemId);
      const note = input.note.trim();
      return issueWrite(
        runtime,
        key,
        projectIssueKey(runtime, key).pipe(
          Effect.andThen(estimateAdjustment(runtime, key)),
          Effect.flatMap((query) =>
            call(runtime, {
              operation: "jira.worklog",
              kind: "write",
              method: "POST",
              path: `/rest/api/3/issue/${encodeURIComponent(key)}/worklog`,
              query,
              body: {
                timeSpent: input.duration.trim(),
                started: jiraStarted(input.startedAt),
                ...(note.length === 0 ? {} : { comment: markdownToAdf(note) }),
              },
              itemId: key,
            }),
          ),
          Effect.flatMap((response) =>
            decodeWorklogCreated(response.body).pipe(Effect.mapError(unexpected)),
          ),
          Effect.map((created) => ({ logId: created.id })),
        ),
      );
    },
    deleteTimeLog: (runtime, itemId, logId, restoreRemaining) => {
      const key = normalizeIssueKey(itemId);
      return issueWrite(
        runtime,
        key,
        projectIssueKey(runtime, key).pipe(
          Effect.andThen(
            restoreRemaining === undefined
              ? estimateAdjustment(runtime, key)
              : Effect.succeed(
                  restoreRemaining === null
                    ? LEAVE_ESTIMATE
                    : { adjustEstimate: "new", newEstimate: restoreRemaining },
                ),
          ),
          Effect.flatMap((query) =>
            call(runtime, {
              operation: "jira.worklog.delete",
              kind: "write",
              method: "DELETE",
              path: `/rest/api/3/issue/${encodeURIComponent(key)}/worklog/${encodeURIComponent(logId)}`,
              query,
              itemId: key,
            }),
          ),
          Effect.asVoid,
        ),
      );
    },
    updateTimeLog: (runtime, itemId, logId, input) => {
      const key = normalizeIssueKey(itemId);
      return issueWrite(
        runtime,
        key,
        projectIssueKey(runtime, key).pipe(
          Effect.andThen(estimateAdjustment(runtime, key)),
          Effect.flatMap((query) =>
            call(runtime, {
              operation: "jira.worklog.update",
              kind: "write",
              method: "PUT",
              path: `/rest/api/3/issue/${encodeURIComponent(key)}/worklog/${encodeURIComponent(logId)}`,
              query,
              body: {
                timeSpent: input.duration.trim(),
                started: jiraStarted(input.startedAt),
                // An empty document clears the note, which leaving the field out would keep.
                comment: markdownToAdf(input.note.trim()),
              },
              itemId: key,
            }),
          ),
          Effect.andThen(readIssue(runtime, key, undefined, ",timetracking")),
          Effect.map((issue) => toTimeTotals(issue.fields.timetracking)),
        ),
      );
    },
    setEstimate: (runtime, itemId, estimate, remaining) => {
      const key = normalizeIssueKey(itemId);
      return issueWrite(
        runtime,
        key,
        projectIssueKey(runtime, key).pipe(
          Effect.andThen(
            call(runtime, {
              operation: "jira.estimate",
              kind: "write",
              method: "PUT",
              path: `/rest/api/3/issue/${encodeURIComponent(key)}`,
              // An edit keeps the remaining estimate unless given, which a set of the field drops.
              body: {
                update: {
                  timetracking: [
                    {
                      edit: {
                        originalEstimate: estimate?.trim() ?? "",
                        ...(remaining === undefined
                          ? {}
                          : { remainingEstimate: remaining?.trim() ?? "" }),
                      },
                    },
                  ],
                },
              },
              itemId: key,
            }),
          ),
          Effect.andThen(readIssue(runtime, key, undefined, ",timetracking")),
          Effect.map((issue) => toTimeTotals(issue.fields.timetracking)),
        ),
      );
    },
    versions,
    createVersion: Effect.fn("JiraSource.createVersion")(function* (runtime, input) {
      const project = yield* call(runtime, {
        operation: "jira.project",
        kind: "read",
        path: projectPath(runtime),
      }).pipe(
        Effect.flatMap((response) =>
          decodeProject(response.body).pipe(Effect.mapError(unexpected)),
        ),
      );
      if (project.id === undefined) return yield* unexpected();
      const response = yield* call(runtime, {
        operation: "jira.version.create",
        kind: "write",
        method: "POST",
        path: "/rest/api/3/version",
        body: {
          name: input.name.trim(),
          projectId: Number(project.id),
          ...(input.releaseDate === undefined ? {} : { releaseDate: input.releaseDate }),
        },
      });
      return toVersion(yield* decodeVersion(response.body).pipe(Effect.mapError(unexpected)));
    }),
    updateVersion: Effect.fn("JiraSource.updateVersion")(function* (runtime, versionId, patch) {
      const versionPath = (id: string) => `/rest/api/3/version/${encodeURIComponent(id)}`;
      const response = yield* call(runtime, {
        operation: "jira.version.update",
        kind: "write",
        method: "PUT",
        path: versionPath(versionId),
        body: {
          ...(patch.name === undefined ? {} : { name: patch.name.trim() }),
          ...(patch.releaseDate === undefined ? {} : { releaseDate: patch.releaseDate }),
          ...(patch.released === undefined ? {} : { released: patch.released }),
          // Jira names the version its unresolved issues move to by that version's own URL.
          ...(patch.moveOpenTo === undefined
            ? {}
            : {
                moveUnfixedIssuesTo: `${originOf(configOf(runtime))}${versionPath(patch.moveOpenTo)}`,
              }),
        },
      });
      return toVersion(yield* decodeVersion(response.body).pipe(Effect.mapError(unexpected)));
    }),
    versionProgress: Effect.fn("JiraSource.versionProgress")(function* (runtime, versionId) {
      // Jira's own version counts follow the Resolution field, while the list marks an issue done
      // by its status category; counting with a search also keeps to the source's label.
      if (!/^\d+$/.test(versionId)) {
        return yield* new WorkInvalid({ detail: `"${versionId}" is not a Jira version id.` });
      }
      const config = configOf(runtime);
      const count = (done: boolean) =>
        call(runtime, {
          operation: "jira.version.counts",
          kind: "read",
          method: "POST",
          path: "/rest/api/3/search/approximate-count",
          body: { jql: versionJql(config.projectKey.toUpperCase(), versionId, config.label, done) },
        }).pipe(
          Effect.flatMap((response) =>
            decodeIssueCount(response.body).pipe(Effect.mapError(unexpected)),
          ),
        );
      const [total, done] = yield* Effect.all([count(false), count(true)], {
        concurrency: "unbounded",
      });
      return { total: total.count, open: Math.max(0, total.count - done.count) };
    }),
    findComment: Effect.fn("JiraSource.findComment")(function* (runtime, itemId, text) {
      const key = yield* projectIssueKey(runtime, itemId);
      const page = (startAt: number) =>
        call(runtime, {
          operation: "jira.comments",
          kind: "read",
          path: `/rest/api/3/issue/${encodeURIComponent(key)}/comment`,
          query: {
            startAt: String(startAt),
            maxResults: String(COMMENTS_PAGE),
            orderBy: "-created",
          },
          itemId: key,
        }).pipe(
          Effect.flatMap((response) =>
            decodeComments(response.body).pipe(Effect.mapError(unexpected)),
          ),
          Effect.filterOrFail(
            (read) => read.startAt === undefined || read.startAt === startAt,
            () => new WorkUnavailable({ detail: "Jira answered for other comments." }),
          ),
        );
      // Newest first. Offsets shift as comments change, so each later page resumes at the last
      // comment read; a walk that loses it or ends short of the total restarts (bounded). With no
      // total, a page with nothing new ends the walk only if it holds just that last comment or is
      // the first and empty; otherwise older comments may still be unread.
      for (let walk = 0; walk < COMMENT_WALKS; walk += 1) {
        let start = 0;
        let boundary: string | undefined;
        for (;;) {
          const read: typeof CommentsResponse.Type = yield* page(start);
          const at =
            boundary === undefined
              ? -1
              : read.comments.findIndex((comment) => comment.id === boundary);
          if (boundary !== undefined && at === -1) break;
          const fresh = read.comments.slice(at + 1);
          const found = fresh.find((comment) => commentText(comment).includes(text));
          if (found !== undefined) return Option.some(toComment(found));
          const end = start + read.comments.length;
          const readAll = read.total !== undefined && end >= read.total;
          if (fresh.length === 0 || readAll) {
            // `at` is -1 on an empty first page and 0 on a page of only the last comment read.
            if (readAll || (read.total === undefined && at <= 0)) return Option.none();
            break;
          }
          boundary = read.comments.at(-1)?.id;
          start = end - 1;
        }
      }
      return yield* new WorkUnavailable({
        detail: "Jira's comments changed while they were read.",
      });
    }),
    snapshots: Effect.fn("JiraSource.snapshots")(function* (runtime, itemIds) {
      const config = configOf(runtime);
      const summaries: Array<WorkItemSummary> = [];
      const keys = itemIds.map(normalizeIssueKey).filter((key) => inProject(config, key));
      for (let index = 0; index < keys.length; index += SNAPSHOT_BATCH) {
        const batch = keys.slice(index, index + SNAPSHOT_BATCH);
        const result = yield* search(runtime, keysJql(batch), batch.length, undefined);
        summaries.push(
          ...result.issues
            .filter((issue) => inProject(config, normalizeIssueKey(issue.key)))
            .map((issue) => toSummary(runtime.sourceId, originOf(config), issue)),
        );
      }
      return summaries;
    }),
  };
  return adapter;
});

const summaryOf = (detail: WorkSourceItemDetail): WorkItemSummary => {
  const {
    body: _body,
    bodyTruncated: _bodyTruncated,
    bodyFidelity: _bodyFidelity,
    scopeFingerprint: _scopeFingerprint,
    comments: _comments,
    commentsTruncated: _commentsTruncated,
    children: _children,
    parentSummary: _parentSummary,
    blocking: _blocking,
    related: _related,
    transitions: _transitions,
    locator: _locator,
    time: _time,
    ...summary
  } = detail;
  return summary;
};
