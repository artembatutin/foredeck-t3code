import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { type ServerConfig } from "@t3tools/contracts/server";
import {
  type WorkManagementSupport,
  type WorkListStatus,
  type WorkSourceId,
  type WorkSourceKind,
  type WorkPriorityOption,
  type WorkWorkflowStatus,
  type WorkOpenItem,
  WorkItemDetail,
  WorkOpenItems,
  WorkLinksResult,
  WorkListResult,
  WorkSourceList,
  WorkSourceWorkflow,
} from "@t3tools/contracts/fd/work-management";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import { persistQuery } from "../../state/queryPersistence.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "../../state/runtime.ts";
import { normalizeWorkLabels, workSupport } from "./model.ts";
import { collectWorkPages, workPageLimit, type WorkSourcePages } from "./paging.ts";
import { type WorkBreakdownProposal, workBreakdownProposal } from "./waitingPanel.ts";

/** One list view: the sources it reads, its server-side filters and how many pages it wants. */
export interface WorkPagedListInput {
  readonly environmentId: EnvironmentId;
  readonly sources: ReadonlyArray<{
    readonly sourceId: WorkSourceId;
    readonly kind: WorkSourceKind;
  }>;
  readonly search?: string | undefined;
  readonly labels?: ReadonlyArray<string> | undefined;
  readonly assignee?: "me" | undefined;
  /** One person's id, or null for unassigned items; only where the sources take the filter. */
  readonly assignedTo?: string | null | undefined;
  readonly types?: ReadonlyArray<string> | undefined;
  readonly statusNames?: ReadonlyArray<string> | undefined;
  readonly fixVersions?: ReadonlyArray<string> | undefined;
  readonly statuses?: ReadonlyArray<WorkListStatus> | undefined;
  readonly pageCount: number;
}

/** The narrowing a paged list adds to each page it asks for, with empty lists left out. */
const listFilters = (input: WorkPagedListInput) => ({
  ...(input.assignee === undefined ? {} : { assignee: input.assignee }),
  ...(input.assignedTo === undefined ? {} : { assignedTo: input.assignedTo }),
  ...(input.types === undefined || input.types.length === 0 ? {} : { types: [...input.types] }),
  ...(input.statusNames === undefined || input.statusNames.length === 0
    ? {}
    : { statusNames: [...input.statusNames] }),
  ...(input.fixVersions === undefined || input.fixVersions.length === 0
    ? {}
    : { fixVersions: [...input.fixVersions] }),
});

export interface WorkBoardWorkflowsInput {
  readonly environmentId: EnvironmentId;
  readonly sourceIds: ReadonlyArray<WorkSourceId>;
  /** From `workWorkflowQuery`: whether the server serves workflows at all. */
  readonly supported: boolean;
}

export interface WorkBoardWorkflows {
  readonly statuses: ReadonlyMap<WorkSourceId, ReadonlyArray<WorkWorkflowStatus> | null>;
  /** Each source's own priorities, highest first; null where it uses Work's levels. */
  readonly priorities: ReadonlyMap<WorkSourceId, ReadonlyArray<WorkPriorityOption> | null>;
  readonly waiting: boolean;
}

export interface WorkProjectOpenItemsInput {
  readonly environmentId: EnvironmentId;
  readonly sourceIds: ReadonlyArray<WorkSourceId>;
}

/** A project's open items across its sources; `more` when a source's read stopped short. */
export interface WorkProjectOpenItems {
  readonly items: ReadonlyArray<WorkOpenItem>;
  readonly more: boolean;
  /** Until every source has answered; a failed source counts nothing. */
  readonly waiting: boolean;
}

export interface WorkPagedSource {
  readonly sourceId: WorkSourceId;
  readonly pages: WorkSourcePages;
}

/**
 * Work reads for one client. Every query refetches when the environment's Work epoch moves, so
 * a change made anywhere (another client, an agent, a watched task file) reaches every list
 * without polling. Reads stay out of the client-guarded scope map; the server authorizes them.
 */
export function createWorkEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const refreshes = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:work:refreshes",
    tag: WS_METHODS.workSubscribeRefreshes,
  });
  // The epoch alone, holding its last value while the stream reconnects: a resubscribe answers the
  // current epoch again, and only a move should refetch (a reconnect already re-runs every read).
  const refreshEpoch = Atom.family((environmentId: EnvironmentId) =>
    Atom.readable((get): number | null =>
      Option.getOrElse(AsyncResult.value(get(refreshes({ environmentId, input: {} }))), () =>
        Option.getOrNull(get.self<number | null>()),
      ),
    ).pipe(Atom.withLabel(`environment-data:work:refresh-epoch:${environmentId}`)),
  );
  const refreshTrigger = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    refreshEpoch(environmentId);
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:work:list",
    persistence: persistQuery(WorkListResult),
    tag: WS_METHODS.workItemsList,
    staleTimeMs: 30_000,
    refreshTrigger,
  });
  // Keyed by a canonical string so every view of the same list shares one atom, whatever object
  // its caller built. Refreshing it refreshes the page queries it last read.
  const pagedListFamily = Atom.family((key: string) => {
    const input = JSON.parse(key) as WorkPagedListInput;
    let lastRead: ReadonlyArray<Atom.Atom<unknown>> = [];
    return Atom.readable(
      (get): ReadonlyArray<WorkPagedSource> => {
        const read: Array<Atom.Atom<unknown>> = [];
        const sources = input.sources.map((source) => ({
          sourceId: source.sourceId,
          pages: collectWorkPages(input.pageCount, (cursor) => {
            const atom = list({
              environmentId: input.environmentId,
              input: {
                sourceId: source.sourceId,
                limit: workPageLimit(source.kind),
                ...(input.search === undefined ? {} : { search: input.search }),
                ...(input.statuses === undefined ? {} : { statuses: [...input.statuses] }),
                ...(input.labels === undefined ? {} : { labels: [...input.labels] }),
                ...listFilters(input),
                ...(cursor === undefined ? {} : { cursor }),
              },
            });
            read.push(atom);
            return get(atom);
          }),
        }));
        lastRead = read;
        return sources;
      },
      (refresh) => {
        for (const atom of lastRead) refresh(atom);
      },
    ).pipe(Atom.withLabel("work:paged-list"));
  });
  const pagedList = (input: WorkPagedListInput) =>
    pagedListFamily(
      JSON.stringify({
        environmentId: input.environmentId,
        sources: input.sources.map((source) => ({ sourceId: source.sourceId, kind: source.kind })),
        ...(input.search === undefined || input.search.length === 0
          ? {}
          : { search: input.search }),
        ...(input.statuses === undefined ? {} : { statuses: [...input.statuses] }),
        ...(input.labels === undefined || input.labels.length === 0
          ? {}
          : { labels: normalizeWorkLabels(input.labels) }),
        ...listFilters(input),
        pageCount: Math.max(1, input.pageCount),
      }),
    );
  const proposal = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:work:proposal",
    tag: WS_METHODS.workProposalsGet,
    staleTimeMs: 15_000,
    refreshTrigger,
  });
  const breakdownProposalsFamily = Atom.family((key: string) => {
    const input = JSON.parse(key) as {
      readonly environmentId: EnvironmentId;
      readonly threadIds: ReadonlyArray<ThreadId>;
    };
    return Atom.readable(
      (get): ReadonlyMap<ThreadId, WorkBreakdownProposal> =>
        new Map(
          input.threadIds.map((threadId) => {
            const read = get(proposal({ environmentId: input.environmentId, input: { threadId } }));
            return [
              threadId,
              workBreakdownProposal(Option.getOrUndefined(AsyncResult.value(read))?.proposal),
            ] as const;
          }),
        ),
    ).pipe(Atom.withLabel("work:breakdown-proposals"));
  });
  /** What each finished Break down thread proposed, for the item lines and rows that name them. */
  const breakdownProposals = (input: {
    readonly environmentId: EnvironmentId;
    readonly threadIds: ReadonlyArray<ThreadId>;
  }) =>
    breakdownProposalsFamily(
      JSON.stringify({
        environmentId: input.environmentId,
        threadIds: [...new Set(input.threadIds)].sort(),
      }),
    );
  const workflow = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:work:workflow",
    persistence: persistQuery(WorkSourceWorkflow),
    tag: WS_METHODS.workSourcesWorkflow,
    staleTimeMs: 60_000,
    refreshTrigger,
  });
  const workflowsFamily = Atom.family((key: string) => {
    const input = JSON.parse(key) as WorkBoardWorkflowsInput;
    return Atom.readable((get): WorkBoardWorkflows => {
      const statuses = new Map<WorkSourceId, ReadonlyArray<WorkWorkflowStatus> | null>();
      const priorities = new Map<WorkSourceId, ReadonlyArray<WorkPriorityOption> | null>();
      let waiting = false;
      for (const sourceId of input.sourceIds) {
        if (!input.supported) {
          statuses.set(sourceId, null);
          priorities.set(sourceId, null);
          continue;
        }
        const read = get(workflow({ environmentId: input.environmentId, input: { sourceId } }));
        const value = Option.getOrUndefined(AsyncResult.value(read));
        if (value === undefined && read._tag !== "Failure") waiting = true;
        statuses.set(sourceId, value?.statuses ?? null);
        priorities.set(sourceId, value?.priorities ?? null);
      }
      return { statuses, priorities, waiting };
    }).pipe(Atom.withLabel("work:board-workflows"));
  });
  /**
   * Each source's workflow for the board, null where it has none to read: a server without the
   * feature (`supported` false) or a read that failed. `waiting` until every read has answered.
   */
  const workflows = (input: WorkBoardWorkflowsInput) =>
    workflowsFamily(
      JSON.stringify({
        environmentId: input.environmentId,
        sourceIds: [...input.sourceIds],
        supported: input.supported,
      }),
    );
  const open = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:work:open",
    persistence: persistQuery(WorkOpenItems),
    tag: WS_METHODS.workItemsOpen,
    staleTimeMs: 60_000,
    refreshTrigger,
  });
  const openItemsFamily = Atom.family((key: string) => {
    const input = JSON.parse(key) as WorkProjectOpenItemsInput;
    const reads = input.sourceIds.map((sourceId) =>
      open({ environmentId: input.environmentId, input: { sourceId } }),
    );
    return Atom.readable(
      (get): WorkProjectOpenItems => {
        const items: Array<WorkOpenItem> = [];
        let more = false;
        let waiting = false;
        for (const atom of reads) {
          const read = get(atom);
          const value = Option.getOrUndefined(AsyncResult.value(read));
          if (value === undefined) {
            if (read._tag !== "Failure") waiting = true;
            continue;
          }
          items.push(...value.items);
          more = more || value.more;
        }
        return { items, more, waiting };
      },
      (refresh) => {
        for (const atom of reads) refresh(atom);
      },
    ).pipe(Atom.withLabel("work:project-open-items"));
  });
  /**
   * A project's open items for its counts on the projects page. Ask only where the server lists
   * `items.open`. Refreshing it re-reads each source, as refreshing a list re-reads its pages.
   */
  const projectOpenItems = (input: WorkProjectOpenItemsInput) =>
    openItemsFamily(
      JSON.stringify({ environmentId: input.environmentId, sourceIds: [...input.sourceIds] }),
    );
  return {
    refreshes,
    pagedList,
    workflows,
    projectOpenItems,
    breakdownProposals,
    sources: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:work:sources",
      persistence: persistQuery(WorkSourceList),
      tag: WS_METHODS.workSourcesList,
      staleTimeMs: 30_000,
      refreshTrigger,
    }),
    list,
    detail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:work:detail",
      persistence: persistQuery(WorkItemDetail),
      tag: WS_METHODS.workItemsGet,
      staleTimeMs: 15_000,
      refreshTrigger,
    }),
    proposal,
    /** Ask only for a source whose capabilities name `fixVersions`. */
    versions: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:work:versions",
      tag: WS_METHODS.workSourcesVersions,
      staleTimeMs: 60_000,
      refreshTrigger,
    }),
    /** Ask only where the environment advertises `sources.types`. */
    types: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:work:types",
      tag: WS_METHODS.workSourcesTypes,
      staleTimeMs: 300_000,
      refreshTrigger,
    }),
    /** Ask only where the environment advertises `versions.release`. */
    versionProgress: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:work:version-progress",
      tag: WS_METHODS.workSourcesVersionProgress,
      staleTimeMs: 30_000,
      refreshTrigger,
    }),
    /** Ask only with `workWorkflowQuery`'s input: an older server refuses this read. */
    workflow,
    people: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:work:people",
      tag: WS_METHODS.workItemsPeople,
      staleTimeMs: 60_000,
    }),
    links: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:work:links",
      persistence: persistQuery(WorkLinksResult),
      tag: WS_METHODS.workLinksList,
      staleTimeMs: 30_000,
      refreshTrigger,
    }),
  };
}

/**
 * Work writes. They run one at a time per environment, since edits to one item are order
 * sensitive, and each is rechecked against the destination's grants by `permissionAtom`.
 * Reads refresh through the epoch the server moves after every write.
 */
export function createWorkCommands<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  const scheduler = createAtomCommandScheduler();
  const serialPerEnvironment = {
    mode: "serial",
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  } as const;
  const command = <
    Tag extends
      | typeof WS_METHODS.workSourcesSave
      | typeof WS_METHODS.workSourcesDisconnect
      | typeof WS_METHODS.workSourcesRestore
      | typeof WS_METHODS.workSourcesTest
      | typeof WS_METHODS.workSourcesCreateVersion
      | typeof WS_METHODS.workSourcesUpdateVersion
      | typeof WS_METHODS.workItemsCreate
      | typeof WS_METHODS.workItemsUpdate
      | typeof WS_METHODS.workItemsSetStatus
      | typeof WS_METHODS.workItemsComment
      | typeof WS_METHODS.workItemsComments
      | typeof WS_METHODS.workItemsEditComment
      | typeof WS_METHODS.workItemsDeleteComment
      | typeof WS_METHODS.workItemsLogTime
      | typeof WS_METHODS.workItemsDeleteTimeLog
      | typeof WS_METHODS.workItemsUpdateTimeLog
      | typeof WS_METHODS.workItemsSetEstimate
      | typeof WS_METHODS.workItemsDismissResult
      | typeof WS_METHODS.workItemsRestoreResult
      | typeof WS_METHODS.workLinksSet
      | typeof WS_METHODS.workRefresh
      | typeof WS_METHODS.workThreadsStart
      | typeof WS_METHODS.workProposalsSave
      | typeof WS_METHODS.workProposalsCreate
      | typeof WS_METHODS.workProposalsClose,
  >(
    label: string,
    tag: Tag,
  ) =>
    createEnvironmentRpcCommand(runtime, {
      label: `environment-data:work:${label}`,
      tag,
      scheduler,
      concurrency: serialPerEnvironment,
    });
  return {
    saveSource: command("save-source", WS_METHODS.workSourcesSave),
    disconnectSource: command("disconnect-source", WS_METHODS.workSourcesDisconnect),
    restoreSource: command("restore-source", WS_METHODS.workSourcesRestore),
    testSource: command("test-source", WS_METHODS.workSourcesTest),
    createVersion: command("create-version", WS_METHODS.workSourcesCreateVersion),
    updateVersion: command("update-version", WS_METHODS.workSourcesUpdateVersion),
    createItem: command("create-item", WS_METHODS.workItemsCreate),
    updateItem: command("update-item", WS_METHODS.workItemsUpdate),
    setStatus: command("set-status", WS_METHODS.workItemsSetStatus),
    comment: command("comment", WS_METHODS.workItemsComment),
    /** A read, run as a command because the panel loads it once, on request. */
    commentsPage: command("comments-page", WS_METHODS.workItemsComments),
    editComment: command("edit-comment", WS_METHODS.workItemsEditComment),
    deleteComment: command("delete-comment", WS_METHODS.workItemsDeleteComment),
    logTime: command("log-time", WS_METHODS.workItemsLogTime),
    deleteTimeLog: command("delete-time-log", WS_METHODS.workItemsDeleteTimeLog),
    updateTimeLog: command("update-time-log", WS_METHODS.workItemsUpdateTimeLog),
    setEstimate: command("set-estimate", WS_METHODS.workItemsSetEstimate),
    dismissResult: command("dismiss-result", WS_METHODS.workItemsDismissResult),
    restoreResult: command("restore-result", WS_METHODS.workItemsRestoreResult),
    setLink: command("set-link", WS_METHODS.workLinksSet),
    refresh: command("refresh", WS_METHODS.workRefresh),
    startThread: command("start-thread", WS_METHODS.workThreadsStart),
    saveProposal: command("save-proposal", WS_METHODS.workProposalsSave),
    createProposalItems: command("create-proposal-items", WS_METHODS.workProposalsCreate),
    closeProposal: command("close-proposal", WS_METHODS.workProposalsClose),
  };
}

/**
 * The Work each connected environment advertises, from a client's own server-config map. A
 * factory because each app builds its config atoms itself.
 */
export function createWorkSupportAtom(
  serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, ServerConfig>>,
) {
  return Atom.make((get) => {
    const supported = new Map<EnvironmentId, WorkManagementSupport>();
    for (const [environmentId, config] of get(serverConfigsAtom)) {
      const support = workSupport(config);
      if (support !== undefined) supported.set(environmentId, support);
    }
    return supported as ReadonlyMap<EnvironmentId, WorkManagementSupport>;
  }).pipe(Atom.withLabel("work:support"));
}
