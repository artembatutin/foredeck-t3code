/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthSettingsWriteScope,
  AuthWorkReadScope,
  AuthWorkWriteScope,
} from "@t3tools/contracts/auth";
import { type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ThreadPullRequestKey } from "@t3tools/contracts/threadPullRequest";
import {
  WorkItemId,
  type WorkItemRef,
  type WorkItemSummary,
  type WorkSourceCapabilities,
  type WorkSourceConfig,
  type WorkSourceKind,
} from "@t3tools/contracts/fd/work-management";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as PullRequestSyncReactor from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import { v2PullRequestThread } from "../../../../testkit/PullRequestFixtures.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import type { WorkActor } from "../authority.ts";
import {
  WorkInvalid,
  WorkItemNotFound,
  WorkStale,
  WorkUnauthenticated,
  WorkUnsupported,
  type WorkDomainError,
} from "../errors.ts";
import { BODY_MAX_CHARS, truncateText } from "../model/bounds.ts";
import { workItemContentFingerprint } from "../model/scope.ts";
import {
  CODE_QUALITY_WRITABLE_STATUSES,
  GITHUB_WRITABLE_STATUSES,
  JIRA_WRITABLE_STATUSES,
  MARKDOWN_WRITABLE_STATUSES,
  SENTRY_WRITABLE_STATUSES,
  workStatusWorkflow,
} from "../model/status.ts";
import * as WorkItemResultStore from "../persistence/WorkItemResultStore.ts";
import * as WorkLinkStore from "../persistence/WorkLinkStore.ts";
import * as WorkMigrations from "../persistence/WorkMigrations.ts";
import * as WorkProposalStore from "../persistence/WorkProposalStore.ts";
import * as WorkSourceStore from "../persistence/WorkSourceStore.ts";
import {
  layerRegistry,
  type WorkSourceAdapter,
  type WorkSourceItemDetail,
  type WorkSourceRuntime,
} from "../sources/WorkSourceAdapter.ts";
import * as WorkService from "../WorkService.ts";

/**
 * Test doubles for the Work service: an in-memory source adapter that records what it was asked
 * and a harness that stands the service on real stores over an in-memory database.
 */

export const at = "2026-10-21T09:00:00.000Z";

export const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope, AuthSettingsWriteScope],
  label: "owner",
};
export const reader: WorkActor = {
  id: "session:reader",
  grants: [AuthWorkReadScope],
  label: "owner",
};
export const agent: WorkActor = {
  id: "thread:thread-1",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "Thread 1",
};

export const markdownConfig = (directory: string): WorkSourceConfig => ({
  kind: "markdown",
  directory,
  autoStart: true,
});

export const jiraConfig = (projectKey: string, email = "me@acme.test"): WorkSourceConfig => ({
  kind: "jira",
  siteUrl: "https://acme.atlassian.net",
  projectKey,
  email,
});

export const projectRow = (
  projectId: ProjectId,
  workspaceRoot: string,
): ProjectStore.ProjectRow => ({
  projectId,
  title: projectId,
  hasCustomTitle: false,
  workspaceRoot,
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  autoPull: false,
  trackedFolders: [],
  faviconPath: null,
  projectIcon: null,
  scripts: [],
  createdAt: at,
  updatedAt: at,
  pinnedAt: null,
  archivedAt: null,
  deletedAt: null,
});

export const threadShell = (
  id: ThreadId,
  projectId: ProjectId,
  overrides: Partial<
    Pick<
      OrchestrationV2ThreadShell,
      | "archivedAt"
      | "settledAt"
      | "deletedAt"
      | "activeRunId"
      | "latestRunId"
      | "title"
      | "pullRequests"
      | "lastErrorClass"
      | "pendingRuntimeRequest"
    >
  > = {},
): OrchestrationV2ThreadShell => ({
  ...v2PullRequestThread({
    id,
    projectId,
    title: "Thread",
    modelSelection: { instanceId: ProviderInstanceId.make("subscription"), model: "model" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests: [],
    latestUserMessageAt: null,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
  }),
  ...overrides,
});

/** Each kind's real writable statuses, so a test over kinds runs each kind's own path. */
const FAKE_STATUSES: Record<WorkSourceKind, WorkSourceCapabilities["statuses"]> = {
  markdown: MARKDOWN_WRITABLE_STATUSES,
  github: GITHUB_WRITABLE_STATUSES,
  jira: JIRA_WRITABLE_STATUSES,
  sentry: SENTRY_WRITABLE_STATUSES,
  "code-quality": CODE_QUALITY_WRITABLE_STATUSES,
};

const fakeCapabilities = (kind: WorkSourceKind): WorkSourceCapabilities => ({
  create: true,
  statuses: FAKE_STATUSES[kind],
  fields: ["title", "body", "labels"],
  comments: "add",
  transitions: false,
  people: kind !== "markdown",
  closeOnMerge: kind !== "code-quality",
});

const fakeDetail = (
  ref: WorkItemRef,
  kind: WorkSourceKind,
  title: string,
): WorkSourceItemDetail => {
  const detail = {
    ref,
    kind,
    key: ref.itemId,
    title,
    status: "todo",
    nativeStatus: null,
    blocked: false,
    priority: null,
    labels: [],
    assignee: null,
    parent: null,
    blockedBy: [],
    url: null,
    updatedAt: at,
    revision: "r1",
    invalid: null,
    body: "",
    bodyTruncated: false,
    bodyFidelity: "exact",
    comments: [],
    commentsTruncated: false,
    children: [],
    blocking: [],
    transitions: [],
  } satisfies Omit<WorkSourceItemDetail, "scopeFingerprint">;
  return { ...detail, scopeFingerprint: workItemContentFingerprint(detail) };
};

const summaryOf = (detail: WorkSourceItemDetail): WorkItemSummary => ({
  ref: detail.ref,
  kind: detail.kind,
  key: detail.key,
  title: detail.title,
  status: detail.status,
  nativeStatus: detail.nativeStatus,
  blocked: detail.blocked,
  priority: detail.priority,
  labels: detail.labels,
  assignee: detail.assignee,
  parent: detail.parent,
  blockedBy: detail.blockedBy,
  url: detail.url,
  ...(detail.nativeId === undefined ? {} : { nativeId: detail.nativeId }),
  updatedAt: detail.updatedAt,
  revision: detail.revision,
  invalid: detail.invalid,
});

const identityOf = (config: WorkSourceConfig): string => {
  switch (config.kind) {
    case "markdown":
      return config.directory;
    case "github":
      return `${config.host}/${config.owner}/${config.name}`;
    case "jira":
      return `${config.siteUrl}/${config.projectKey}`;
    case "sentry":
      return `${config.baseUrl}/${config.organization}/${config.projects.join(",")}`;
    case "code-quality":
      return `sonarqube:${config.severities.join(",")}`;
  }
};

export interface FakeAdapter {
  readonly adapter: WorkSourceAdapter;
  /**
   * Source calls in order: `list`, `get:<itemId>`, `create`, `update`, `setStatus`, `comment`,
   * `logTime`, `deleteTimeLog`, `updateTimeLog`, `setEstimate`, `findComment`, `snapshots`.
   */
  readonly calls: ReadonlyArray<string>;
  readonly count: (call: string) => number;
  /** Identities `prepare` ran for. */
  readonly prepared: ReadonlyArray<string>;
  /**
   * Changes a stored item as its tracker would, behind Work's back, moving its revision. A Jira
   * item's `transitions` are what a `setStatus` naming a transition may take.
   */
  readonly edit: (itemId: string, patch: Partial<WorkSourceItemDetail>) => void;
  /** The items as stored, by id. */
  readonly item: (itemId: string) => WorkSourceItemDetail | undefined;
  readonly tested: ReadonlyArray<{
    readonly identity: string;
    readonly secret: string | undefined;
  }>;
  readonly comments: ReadonlyArray<{
    readonly itemId: WorkItemId;
    readonly body: string;
    readonly actorId: string;
  }>;
  /**
   * The time logged through `logTime`, as `updateTimeLog` last left it, and not deleted;
   * `setEstimate` writes `estimates`, and `remainingEstimates` when given a remaining estimate.
   */
  readonly timeLogs: ReadonlyArray<{
    readonly logId: string;
    readonly itemId: WorkItemId;
    readonly duration: string;
    readonly startedAt: string;
    readonly note: string;
  }>;
  readonly estimates: ReadonlyMap<WorkItemId, string | null>;
  readonly remainingEstimates: ReadonlyMap<WorkItemId, string | null>;
  /** The remaining estimate an undo of a log restored, by item; null for none. */
  readonly restoredRemaining: ReadonlyMap<WorkItemId, string | null>;
  readonly watchers: { readonly started: number; readonly stopped: number };
  /** While set, every source call (tests included) fails with it. */
  fail: WorkDomainError | null;
  /** While set, `create` reports that it entered and waits to be released. */
  createGate: {
    readonly entered: Deferred.Deferred<void>;
    readonly release: Deferred.Deferred<void>;
  } | null;
  /** While set, `snapshots` reports that it read and waits to be released before returning. */
  snapshotsGate: {
    readonly entered: Deferred.Deferred<void>;
    readonly release: Deferred.Deferred<void>;
  } | null;
}

/**
 * An adapter over an in-memory item map. A Markdown directory named `nope` fails `test` as
 * invalid, and a Jira source without a token fails it as unauthenticated.
 */
export const fakeAdapter = (
  kind: WorkSourceKind,
  options: {
    /** Ending the queue ends the watch stream, as a vanished directory would. */
    readonly watch?: Queue.Queue<void, Cause.Done>;
    /** Runs when a watch stream ends, before the stop is counted. */
    readonly onWatchEnd?: Effect.Effect<unknown>;
    /** The id `create` gives its n-th item; `item-<n>` by default. */
    readonly mintId?: (n: number) => string;
    /** False for a kind whose real adapter takes no thread results, as SonarQube's. */
    readonly postsThreadResults?: boolean;
  } = {},
): FakeAdapter => {
  const items = new Map<string, WorkSourceItemDetail>();
  const calls: Array<string> = [];
  const prepared: Array<string> = [];
  const tested: Array<{ readonly identity: string; readonly secret: string | undefined }> = [];
  const comments: Array<{
    readonly itemId: WorkItemId;
    readonly body: string;
    readonly actorId: string;
  }> = [];
  const timeLogs: Array<FakeAdapter["timeLogs"][number]> = [];
  const estimates = new Map<WorkItemId, string | null>();
  const remainingEstimates = new Map<WorkItemId, string | null>();
  const restoredRemaining = new Map<WorkItemId, string | null>();
  let loggedCount = 0;
  const watchers = { started: 0, stopped: 0 };
  const state: {
    fail: WorkDomainError | null;
    createGate: FakeAdapter["createGate"];
    snapshotsGate: FakeAdapter["snapshotsGate"];
  } = {
    fail: null,
    createGate: null,
    snapshotsGate: null,
  };
  let minted = 0;

  const call = <A>(
    name: string,
    run: () => Effect.Effect<A, WorkDomainError>,
  ): Effect.Effect<A, WorkDomainError> =>
    Effect.suspend(() => {
      calls.push(name);
      return state.fail === null ? run() : Effect.fail(state.fail);
    });
  const keyOf = (runtime: WorkSourceRuntime, itemId: string) =>
    `${runtime.identity}\u0000${itemId}`;
  const find = (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
  ): Effect.Effect<WorkSourceItemDetail, WorkItemNotFound> => {
    const detail = items.get(keyOf(runtime, itemId));
    return detail === undefined
      ? Effect.fail(new WorkItemNotFound({ itemId }))
      : Effect.succeed(detail);
  };
  /** Refuses a write based on another revision, as every real adapter does. */
  const checked = (
    detail: WorkSourceItemDetail,
    expectedRevision: string | undefined,
  ): Effect.Effect<WorkSourceItemDetail, WorkStale> =>
    expectedRevision === undefined || expectedRevision === detail.revision
      ? Effect.succeed(detail)
      : Effect.fail(new WorkStale({ itemId: detail.ref.itemId, current: summaryOf(detail) }));
  const put = (runtime: WorkSourceRuntime, detail: WorkSourceItemDetail) => {
    const stored = { ...detail, scopeFingerprint: workItemContentFingerprint(detail) };
    items.set(keyOf(runtime, detail.ref.itemId), stored);
    return summaryOf(stored);
  };
  const ownItems = (runtime: WorkSourceRuntime) =>
    [...items.entries()]
      .filter(([key]) => key.startsWith(`${runtime.identity}\u0000`))
      .map(([, detail]) => detail);
  const watchQueue = options.watch;

  const adapter: WorkSourceAdapter = {
    kind,
    capabilities: fakeCapabilities(kind),
    postsThreadResults: options.postsThreadResults ?? true,
    identity: identityOf,
    test: ({ config, secret }) =>
      Effect.suspend((): Effect.Effect<{ readonly identity: string }, WorkDomainError> => {
        const identity = identityOf(config);
        tested.push({ identity, secret });
        if (state.fail !== null) return Effect.fail(state.fail);
        if (config.kind === "markdown" && config.directory === "nope") {
          return Effect.fail(new WorkInvalid({ detail: "That directory cannot hold tasks." }));
        }
        if (config.kind === "jira" && secret === undefined) {
          return Effect.fail(new WorkUnauthenticated({ detail: "Jira needs an API token." }));
        }
        return Effect.succeed({ identity });
      }),
    // Recorded with how it was read, so a test can tell a read that spends a host's reserve.
    workflow: (runtime) =>
      call(runtime.interactive ? "workflow:interactive" : "workflow", () =>
        Effect.succeed(workStatusWorkflow(FAKE_STATUSES[kind])),
      ),
    prepare: (runtime) =>
      Effect.sync(() => {
        prepared.push(runtime.identity);
      }),
    list: (runtime, query) =>
      call("list", () =>
        Effect.succeed({
          items: ownItems(runtime)
            .filter(
              (detail) =>
                query.statuses === undefined ||
                (query.statuses as ReadonlyArray<string>).includes(detail.status),
            )
            .map(summaryOf),
          nextCursor: null,
          stale: false,
        }),
      ),
    get: (runtime, itemId) => call(`get:${itemId}`, () => find(runtime, itemId)),
    people: () => Effect.succeed([]),
    create: (runtime, input) =>
      call("create", () =>
        Effect.gen(function* () {
          const gate = state.createGate;
          if (gate !== null) {
            yield* Deferred.succeed(gate.entered, undefined);
            yield* Deferred.await(gate.release);
          }
          minted += 1;
          const itemId = WorkItemId.make(options.mintId?.(minted) ?? `item-${minted}`);
          // Served cut at the wire cap, as every source serves a body.
          const body = truncateText(input.body ?? "", BODY_MAX_CHARS);
          return put(runtime, {
            ...fakeDetail({ sourceId: runtime.sourceId, itemId }, kind, input.title),
            body: body.text,
            bodyTruncated: body.truncated,
            labels: input.labels ?? [],
            parent: input.parent ?? null,
          });
        }),
      ),
    update: (runtime, patch) =>
      call("update", () =>
        find(runtime, patch.ref.itemId).pipe(
          Effect.flatMap((detail) => checked(detail, patch.expectedRevision)),
          Effect.map((detail) =>
            put(runtime, {
              ...detail,
              title: patch.title ?? detail.title,
              body: patch.body ?? detail.body,
              revision: `${detail.revision}+`,
            }),
          ),
        ),
      ),
    setStatus: (runtime, input) =>
      call("setStatus", () =>
        input.transitionId !== undefined
          ? find(runtime, input.ref.itemId).pipe(
              Effect.flatMap((detail) => checked(detail, input.expectedRevision)),
              Effect.flatMap((detail): Effect.Effect<WorkItemSummary, WorkDomainError> => {
                const transition = detail.transitions.find(
                  (entry) => entry.id === input.transitionId,
                );
                if (transition === undefined) {
                  return Effect.fail(new WorkInvalid({ detail: "No such transition." }));
                }
                if (transition.requiresFields) {
                  return Effect.fail(new WorkUnsupported({ detail: "It needs fields." }));
                }
                return Effect.succeed(
                  put(runtime, {
                    ...detail,
                    status: transition.to,
                    nativeStatus: { id: transition.id, name: transition.toName },
                    revision: `${detail.revision}+`,
                  }),
                );
              }),
            )
          : find(runtime, input.ref.itemId).pipe(
              Effect.filterOrFail(
                () => input.status === undefined || FAKE_STATUSES[kind].includes(input.status),
                () =>
                  new WorkUnsupported({ detail: `A ${kind} item cannot be set ${input.status}.` }),
              ),
              Effect.flatMap((detail) => checked(detail, input.expectedRevision)),
              Effect.map((detail) =>
                put(runtime, {
                  ...detail,
                  status: input.status ?? detail.status,
                  revision: `${detail.revision}+`,
                }),
              ),
            ),
      ),
    comment: (runtime, itemId, body, actor) =>
      call("comment", () =>
        find(runtime, itemId).pipe(
          Effect.map(() => {
            comments.push({ itemId, body, actorId: actor.id });
            return { commentId: `comment-${comments.length}` };
          }),
        ),
      ),
    logTime: (runtime, itemId, input) =>
      call("logTime", () =>
        find(runtime, itemId).pipe(
          Effect.map(() => {
            loggedCount += 1;
            const logId = `log-${loggedCount}`;
            timeLogs.push({ logId, itemId, ...input });
            return { logId };
          }),
        ),
      ),
    deleteTimeLog: (runtime, itemId, logId, restoreRemaining) =>
      call("deleteTimeLog", () =>
        find(runtime, itemId).pipe(
          Effect.map(() => {
            const index = timeLogs.findIndex((log) => log.logId === logId);
            if (index !== -1) timeLogs.splice(index, 1);
            if (restoreRemaining !== undefined) restoredRemaining.set(itemId, restoreRemaining);
          }),
        ),
      ),
    // Totals other than the estimate need durations parsed; the fake reports none.
    updateTimeLog: (runtime, itemId, logId, input) =>
      call("updateTimeLog", () =>
        find(runtime, itemId).pipe(
          Effect.map(() => {
            const index = timeLogs.findIndex((log) => log.logId === logId);
            if (index !== -1) timeLogs[index] = { logId, itemId, ...input };
            return {
              originalEstimate: estimates.get(itemId) ?? null,
              originalEstimateSeconds: null,
              timeSpent: null,
              timeSpentSeconds: null,
              remaining: null,
              remainingSeconds: null,
            };
          }),
        ),
      ),
    setEstimate: (runtime, itemId, estimate, remaining) =>
      call("setEstimate", () =>
        find(runtime, itemId).pipe(
          Effect.map(() => {
            estimates.set(itemId, estimate);
            if (remaining !== undefined) remainingEstimates.set(itemId, remaining);
            return {
              originalEstimate: estimate,
              originalEstimateSeconds: null,
              timeSpent: null,
              timeSpentSeconds: null,
              remaining: remainingEstimates.get(itemId) ?? null,
              remainingSeconds: null,
            };
          }),
        ),
      ),
    // Every comment `comment` added, whatever `get` shows.
    findComment: (runtime, itemId, text) =>
      call("findComment", () =>
        find(runtime, itemId).pipe(
          Effect.map(() => {
            const index = comments.findIndex(
              (comment) => comment.itemId === itemId && comment.body.includes(text),
            );
            const found = comments[index];
            return found === undefined
              ? Option.none()
              : Option.some({
                  id: `comment-${index + 1}`,
                  author: { id: found.actorId, label: found.actorId },
                  body: found.body,
                  createdAt: "2026-10-25T00:00:00.000Z",
                  updatedAt: null,
                });
          }),
        ),
      ),
    snapshots: (runtime, itemIds) =>
      call("snapshots", () =>
        Effect.gen(function* () {
          const read = itemIds.flatMap((itemId) => {
            const detail = items.get(keyOf(runtime, itemId));
            return detail === undefined ? [] : [summaryOf(detail)];
          });
          const gate = state.snapshotsGate;
          if (gate !== null) {
            yield* Deferred.succeed(gate.entered, undefined);
            yield* Deferred.await(gate.release);
          }
          return read;
        }),
      ),
    ...(watchQueue === undefined
      ? {}
      : {
          watch: () => {
            watchers.started += 1;
            return Stream.fromQueue(watchQueue).pipe(
              Stream.ensuring(
                (options.onWatchEnd ?? Effect.void).pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      watchers.stopped += 1;
                    }),
                  ),
                ),
              ),
            );
          },
        }),
  };

  const storedKey = (itemId: string) =>
    [...items.keys()].find((key) => key.endsWith(`\u0000${itemId}`));
  return {
    adapter,
    calls,
    count: (name) => calls.filter((call) => call === name).length,
    prepared,
    edit: (itemId, patch) => {
      const key = storedKey(itemId);
      const detail = key === undefined ? undefined : items.get(key);
      if (key === undefined || detail === undefined) throw new Error(`No item ${itemId}`);
      const next = { ...detail, ...patch, revision: `${detail.revision}~` };
      items.set(key, { ...next, scopeFingerprint: workItemContentFingerprint(next) });
    },
    item: (itemId) => {
      const key = storedKey(itemId);
      return key === undefined ? undefined : items.get(key);
    },
    tested,
    comments,
    timeLogs,
    estimates,
    remainingEstimates,
    restoredRemaining,
    watchers,
    get fail() {
      return state.fail;
    },
    set fail(value) {
      state.fail = value;
    },
    get createGate() {
      return state.createGate;
    },
    set createGate(value) {
      state.createGate = value;
    },
    get snapshotsGate() {
      return state.snapshotsGate;
    },
    set snapshotsGate(value) {
      state.snapshotsGate = value;
    },
  };
};

/**
 * The Work service over real stores on an in-memory database, with the project, projection and
 * secret stores replaced by maps the test edits directly.
 */
export const makeHarness = (adapters: ReadonlyArray<WorkSourceAdapter>) => {
  const projects = new Map<ProjectId, ProjectStore.ProjectRow>();
  const threads = new Map<ThreadId, OrchestrationV2ThreadShell>();
  /** Run records by thread, as far as the reactor reads them (id, status, completion). */
  const runs = new Map<
    ThreadId,
    ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status" | "completedAt" | "requestedAt">>
  >();
  const secrets = new Map<string, string>();
  /** The pull requests the reactor asked core to read again, in order. */
  const pullRequestRereads: Array<ThreadPullRequestKey> = [];
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const persistence = Layer.mergeAll(
    WorkSourceStore.layer,
    WorkLinkStore.layer,
    WorkItemResultStore.layer,
    WorkProposalStore.layer,
  ).pipe(Layer.provide(WorkMigrations.layer), Layer.provideMerge(SqlitePersistence.layerMemory));
  const stores = Layer.mergeAll(
    Layer.mock(ProjectStore.ProjectStoreV2)({
      get: (projectId) =>
        Effect.sync(() => {
          const project = projects.get(projectId);
          return project === undefined ? Option.none() : Option.some(project);
        }),
      list: (options) =>
        Effect.sync(() =>
          [...projects.values()].filter(
            (project) =>
              options?.projectIds === undefined || options.projectIds.includes(project.projectId),
          ),
        ),
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getThreadShell: (threadId) => Effect.sync(() => threads.get(threadId) ?? null),
      getThreadRecords: (threadId, _fields, filter) =>
        Effect.sync(
          () =>
            ({
              runs: (runs.get(threadId) ?? []).filter(
                (run) => filter?.runIds === undefined || filter.runIds.includes(run.id),
              ),
            }) as never,
        ),
    }),
    Layer.mock(PullRequestSyncReactor.PullRequestSyncReactor)({
      requestSync: (key) =>
        Effect.sync(() => {
          pullRequestRereads.push(key);
        }),
    }),
    Layer.mock(ServerSecretStore.ServerSecretStore)({
      get: (name) =>
        Effect.sync(() => {
          const value = secrets.get(name);
          return value === undefined ? Option.none() : Option.some(encoder.encode(value));
        }),
      set: (name, value) =>
        Effect.sync(() => {
          secrets.set(name, decoder.decode(value));
        }),
      remove: (name) =>
        Effect.sync(() => {
          secrets.delete(name);
        }),
    }),
  );
  const layer = WorkService.layer.pipe(
    Layer.provide(layerRegistry(adapters)),
    Layer.provideMerge(stores),
    Layer.provideMerge(persistence),
    Layer.provide(NodeServices.layer),
    Layer.provide(NodeCrypto.layer),
  );
  return { layer, projects, threads, runs, secrets, pullRequestRereads };
};

export type Harness = ReturnType<typeof makeHarness>;
