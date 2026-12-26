// oxlint-disable-next-line effecttsgo/node-builtin-import -- secret names hash synchronously.
import * as NodeCrypto from "node:crypto";

import {
  AuthSettingsWriteScope,
  AuthWorkReadScope,
  AuthWorkWriteScope,
} from "@t3tools/contracts/auth";
import { type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { type ThreadPullRequestKey } from "@t3tools/contracts/threadPullRequest";
import {
  type WorkComment,
  type WorkCommentDeleteInput,
  type WorkCommentEditInput,
  type WorkCommentInput,
  type WorkCommentResult,
  type WorkCommentsPage,
  type WorkCommentsPageInput,
  type WorkDismissResultInput,
  type WorkHeldOutcome,
  type WorkHeldResult,
  type WorkItemCreateInput,
  type WorkItemDetail,
  type WorkItemGetInput,
  WorkItemId,
  type WorkItemPatch,
  type WorkItemRef,
  type WorkItemSummary,
  workItemAtPickup,
  type WorkLinkSetInput,
  type WorkLinkSetResult,
  type WorkLinksQuery,
  type WorkLinksResult,
  WorkListQuery,
  type WorkListFilter,
  workListQueryFilters,
  type WorkListResult,
  type WorkPeopleQuery,
  type WorkPeopleResult,
  type WorkRefreshInput,
  type WorkRestoreResultInput,
  type WorkSetStatusInput,
  type WorkSource,
  type WorkSourceConfig,
  type WorkSourceHealth,
  WorkSourceId,
  type WorkSourceList,
  type WorkSourceRefInput,
  type WorkSourceSaveInput,
  type WorkSourcesListInput,
  type WorkSourceTestInput,
  type WorkSourceTestResult,
  type WorkSourceWorkflow,
  type WorkSourceWorkflowInput,
  type WorkSourceVersions,
  type WorkSourceVersionsInput,
  type WorkSourceTypes,
  type WorkSourceTypesInput,
  type WorkVersion,
  type WorkVersionCreateInput,
  type WorkVersionProgress,
  type WorkVersionProgressInput,
  type WorkVersionUpdateInput,
  type WorkOpenItems,
  type WorkOpenItemsInput,
  type WorkThreadLink,
  type WorkThreadLinkOrigin,
  type WorkThreadLinkResult,
  type WorkThreadMode,
  WORK_JIRA_MOVE_MOMENTS,
  workJiraMoveStatus,
  workRunOutcome,
  workSourceClosesOnMerge,
  workDurationProblem,
  workEstimateProblem,
  workRemainingProblem,
  type WorkDeleteTimeLogInput,
  type WorkUpdateTimeLogInput,
  type WorkTimeTotals,
  type WorkLogTimeInput,
  type WorkLogTimeResult,
  type WorkSetEstimateInput,
} from "@t3tools/contracts/fd/work-management";
import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { requireGrants, isAgentActor, type WorkActor } from "./authority.ts";
import {
  WorkConflict,
  type WorkDomainError,
  WorkForbidden,
  WorkInvalid,
  WorkSourceNotFound,
  WorkSourceStale,
  WorkUnavailable,
  WorkUnsupported,
} from "./errors.ts";
import { attributeComment } from "./model/attribution.ts";
import { AGENT_COMMENT_MAX_CHARS, OPEN_LINKS_MAX } from "./model/bounds.ts";
import { canonicalItemId } from "./model/itemId.ts";
import { markWorkPostedComments } from "./model/postedComment.ts";
import { workItemLinkScope } from "./model/scope.ts";
import {
  threadPullRequestComment,
  threadPullRequestReference,
  threadResultComment,
  threadResultDue,
  threadResultPullRequest,
  threadResultReference,
} from "./model/threadResult.ts";
import * as WorkItemResultStore from "./persistence/WorkItemResultStore.ts";
import * as WorkLinkStore from "./persistence/WorkLinkStore.ts";
import * as WorkProposalStore from "./persistence/WorkProposalStore.ts";
import * as WorkSourceStore from "./persistence/WorkSourceStore.ts";
import { directoriesOverlap } from "./sources/sourceRoot.ts";
import {
  type WorkSourceAdapter,
  type WorkSourceDocument,
  type WorkSourceDocumentRead,
  type WorkSourceParentRead,
  WorkSourceAdapterRegistry,
  type WorkSourceItemDetail,
  type WorkSourceRepository,
  type WorkSourceRuntime,
} from "./sources/WorkSourceAdapter.ts";
import { isClosed } from "./model/status.ts";
import { makeWorkStatusMoves } from "./WorkStatusMoves.ts";
import { makeWorkProposals, type WorkProposalMethods, WorkOwnedLabels } from "./WorkProposals.ts";

const LIST_TTL = "30 seconds";
/** One source's poll read gives up after this, so a hung host never holds up the others. */
const SOURCE_POLL_DEADLINE = "30 seconds";
const ITEM_TTL = "15 seconds";
const CACHE_CAPACITY = 256;
const LIST_FILTER_NAMES: Record<WorkListFilter, string> = {
  assignee: "assignee",
  type: "issue type",
  status: "status",
  version: "fix version",
};

/** Open statuses a count reads, and the pages it reads of them: the list's own automatic budget. */
const OPEN_STATUSES = ["todo", "in_progress", "unknown"] as const;
const OPEN_PAGE_BUDGET = 5;
/** How long a `clientRequestId` replays its stored result for create and comment. */
const REQUEST_REPLAY_MS = 24 * 60 * 60 * 1000;
const REQUEST_REPLAY_CAPACITY = 1000;
const OPEN_LINK_READ_CONCURRENCY = 8;
/** Longer than the 30-second deadline a source gives a request, so its own timeout reports first. */
const RESULT_POST_DEADLINE = Duration.seconds(60);
/** A failed result post waits this long, then twice as long each time, before it is tried again. */
const RESULT_RETRY_MS = 4 * 60_000;
const RESULT_RETRY_MAX_MS = 60 * 60_000;
/** Held results one sweep reads again; each sweep takes the next ones, then starts over. */
const HELD_SWEEP_MAX = 500;
/** How long a result the person released stays restorable by their Undo. */
const RESULT_RESTORE_WINDOW = Duration.minutes(15);
/** A released result is kept this long, so an Undo past the window is refused, not half done. */
const RESULT_RELEASE_KEEP = Duration.days(1);
const HELD_SNAPSHOT_BATCH = 50;

/**
 * Work posts a thread's result under this actor. It is not an agent's, so no attribution is
 * added: the text is Work's fixed template.
 */
const RESULT_ACTOR: WorkActor = {
  id: "work:thread-result",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "Work",
};

/**
 * Work closes an item whose pull request merged under this actor, when its source is set to. Not
 * an agent's, and not a person's session: the write is Work's own.
 */
const CLOSE_ACTOR: WorkActor = {
  id: "work:close-on-merge",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "Work",
};

/**
 * A thread another module launched (a Factory delivery) moves its Markdown item to in progress
 * under this actor. The Markdown adapter does not attribute status writes.
 */
const AUTO_START_ACTOR: WorkActor = {
  id: "work:auto-start",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "Work",
};

const toHeld = (row: WorkItemResultStore.StoredWorkItemResult): WorkHeldResult => ({
  ended: row.ended,
  outcome: row.outcome,
  at: row.at,
  ...(row.pullRequestNumber === null ? {} : { pullRequestNumber: row.pullRequestNumber }),
  ...(row.ended === "proposal" && row.threadId !== null ? { threadId: row.threadId } : {}),
  ...(row.statusMoveSkipped === null ? {} : { statusMoveSkipped: row.statusMoveSkipped }),
  ...(row.markDoneFailed === null ? {} : { markDoneFailed: row.markDoneFailed }),
});

/**
 * The merged pull request that may close a held item: one linked to the thread whose run ended,
 * never a stack member, and the one the result named unless that one was closed unmerged; for a
 * delivery, its own. A merge from before the result's `closeAfter` never counts: not one made
 * before the run began, nor one already seen when the source was set to close on merge.
 */
const mergedPullRequest = (
  row: WorkItemResultStore.StoredWorkItemResult,
  shell: OrchestrationV2ThreadShell,
) => {
  const closeAfter = row.closeAfter;
  const linked = (shell.pullRequests ?? []).filter(
    (link) =>
      row.ended === "delivery" || (link.source !== "stack" && link.source !== "stack-dismissed"),
  );
  const merged = linked.filter((link) => {
    if (link.snapshot?.state !== "merged") return false;
    if (closeAfter === null) return true;
    const mergedAt = link.snapshot.mergedAt;
    return mergedAt != null && Date.parse(mergedAt) >= Date.parse(closeAfter);
  });
  const named =
    row.pullRequestNumber === null
      ? undefined
      : linked.find((link) => link.number === row.pullRequestNumber);
  if (row.ended === "delivery")
    return named === undefined ? undefined : merged.find((link) => link === named);
  if (named === undefined || named.snapshot?.state === "closed") return merged[0];
  return merged.find((link) => link === named);
};

/**
 * The open pull requests of a settled thread whose merge would close a held item. Core stops
 * reading a settled thread's pull requests, so these are the ones Work has to ask for.
 */
const awaitedPullRequests = (
  row: WorkItemResultStore.StoredWorkItemResult,
  shell: OrchestrationV2ThreadShell,
) =>
  shell.settledAt === null && shell.settledOverride !== "settled"
    ? []
    : (shell.pullRequests ?? []).filter(
        (link) =>
          link.snapshot?.state === "open" &&
          (row.ended === "delivery"
            ? link.number === row.pullRequestNumber
            : link.source !== "stack" && link.source !== "stack-dismissed"),
      );

/** What a poll compares: the page as listed, so any change a list would show counts. */
const pageFingerprint = (page: WorkListResult) => JSON.stringify(page.items);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Cache keys carry their source's cache generation, so a bump makes its older entries unreachable. */
const ListCacheKey = Schema.fromJsonString(
  Schema.Tuple([WorkSourceId, WorkListQuery, Schema.Number]),
);
const encodeListKey = Schema.encodeSync(ListCacheKey);
const decodeListKey = Schema.decodeSync(ListCacheKey);
const ItemCacheKey = Schema.fromJsonString(Schema.Tuple([WorkSourceId, WorkItemId, Schema.Number]));
const encodeItemKey = Schema.encodeSync(ItemCacheKey);
const decodeItemKey = Schema.decodeSync(ItemCacheKey);
const SummariesCacheKey = Schema.fromJsonString(
  Schema.Tuple([WorkSourceId, Schema.Array(WorkItemId), Schema.Number]),
);
const encodeSummariesKey = Schema.encodeSync(SummariesCacheKey);
const decodeSummariesKey = Schema.decodeSync(SummariesCacheKey);
const WorkflowCacheKey = Schema.fromJsonString(Schema.Tuple([WorkSourceId, Schema.Number]));
const encodeWorkflowKey = Schema.encodeSync(WorkflowCacheKey);
const decodeWorkflowKey = Schema.decodeSync(WorkflowCacheKey);

/** A source as the service hands it to an adapter, plus its stored record. */
export interface ResolvedSource {
  readonly stored: WorkSourceStore.StoredWorkSource;
  readonly adapter: WorkSourceAdapter;
  readonly runtime: WorkSourceRuntime;
}

/** A source the reactor may watch; `resolved` is null while its project or token cannot be read. */
export interface WatchableSource {
  readonly stored: WorkSourceStore.StoredWorkSource;
  readonly resolved: ResolvedSource | null;
}

export class WorkService extends Context.Service<
  WorkService,
  {
    readonly listSources: (
      actor: WorkActor,
      input: WorkSourcesListInput,
    ) => Effect.Effect<WorkSourceList, WorkDomainError>;
    readonly saveSource: (
      actor: WorkActor,
      input: WorkSourceSaveInput,
    ) => Effect.Effect<WorkSource, WorkDomainError>;
    readonly disconnectSource: (
      actor: WorkActor,
      input: WorkSourceRefInput,
    ) => Effect.Effect<WorkSource, WorkDomainError>;
    readonly restoreSource: (
      actor: WorkActor,
      input: WorkSourceRefInput,
    ) => Effect.Effect<WorkSource, WorkDomainError>;
    readonly testSource: (
      actor: WorkActor,
      input: WorkSourceTestInput,
    ) => Effect.Effect<WorkSourceTestResult, WorkDomainError>;
    readonly listItems: (
      actor: WorkActor,
      query: WorkListQuery,
    ) => Effect.Effect<WorkListResult, WorkDomainError>;
    /**
     * A source's open items as far as a list reads them by itself, for counts. Read in the
     * background, at most once per cache generation of the source.
     */
    readonly openItems: (
      actor: WorkActor,
      input: WorkOpenItemsInput,
    ) => Effect.Effect<WorkOpenItems, WorkDomainError>;
    readonly getItem: (
      actor: WorkActor,
      input: WorkItemGetInput,
    ) => Effect.Effect<WorkItemDetail, WorkDomainError>;
    /**
     * The description of the item's parent, or why it could not be read; null when the item has
     * none. A Jira source reads the parent Jira names in any project of its site; other sources
     * read it as an item of their own.
     */
    readonly getItemParent: (
      actor: WorkActor,
      input: WorkItemGetInput,
    ) => Effect.Effect<WorkSourceParentRead | null, WorkDomainError>;
    /** The pages the item links to, such as a Jira issue's Confluence pages; none elsewhere. */
    readonly listItemDocuments: (
      actor: WorkActor,
      input: WorkItemGetInput & { readonly withParent: boolean },
    ) => Effect.Effect<ReadonlyArray<WorkSourceDocument>, WorkDomainError>;
    /**
     * The type names a child of the item can be created as, and whether the first that answers
     * takes an estimate; undefined when the source cannot tell.
     */
    readonly listChildTypes: (
      actor: WorkActor,
      input: WorkItemGetInput & { readonly type: { readonly id: string; readonly name: string } },
    ) => Effect.Effect<
      { readonly types: ReadonlyArray<string>; readonly takesEstimate: boolean } | undefined,
      WorkDomainError
    >;
    /**
     * Whether an item created in the source as `type` (its default when omitted) takes an
     * estimate; undefined when the source has no estimates.
     */
    readonly takesEstimate: (
      actor: WorkActor,
      input: {
        readonly sourceId: WorkSourceId;
        readonly type?: string | undefined;
        readonly parent?: WorkItemId | undefined;
      },
    ) => Effect.Effect<boolean | undefined, WorkDomainError>;
    /** One cut of a page `listItemDocuments` lists for the item at the time of the call. */
    readonly readItemDocument: (
      actor: WorkActor,
      input: WorkItemGetInput & { readonly url: string; readonly part: number },
    ) => Effect.Effect<WorkSourceDocumentRead, WorkDomainError>;
    readonly listPeople: (
      actor: WorkActor,
      query: WorkPeopleQuery,
    ) => Effect.Effect<WorkPeopleResult, WorkDomainError>;
    /** A source's statuses in board order, cached like a list until the source changes. */
    readonly workflow: (
      actor: WorkActor,
      input: WorkSourceWorkflowInput,
    ) => Effect.Effect<WorkSourceWorkflow, WorkDomainError>;
    /** The versions of a source's project an item can be fixed in. */
    readonly versions: (
      actor: WorkActor,
      input: WorkSourceVersionsInput,
    ) => Effect.Effect<WorkSourceVersions, WorkDomainError>;
    /** The issue types an item can be created as in a source, for a person choosing one. */
    readonly creatableTypes: (
      actor: WorkActor,
      input: WorkSourceTypesInput,
    ) => Effect.Effect<WorkSourceTypes, WorkDomainError>;
    /** Creates a version in a source's project. No agent tool calls it. */
    readonly createVersion: (
      actor: WorkActor,
      input: WorkVersionCreateInput,
    ) => Effect.Effect<WorkVersion, WorkDomainError>;
    /**
     * Renames a version, changes its release date, or releases or unreleases it, moving its open
     * items on release where asked. No agent tool calls it.
     */
    readonly updateVersion: (
      actor: WorkActor,
      input: WorkVersionUpdateInput,
    ) => Effect.Effect<WorkVersion, WorkDomainError>;
    /** How many items a version fixes and how many of them are still open. */
    readonly versionProgress: (
      actor: WorkActor,
      input: WorkVersionProgressInput,
    ) => Effect.Effect<WorkVersionProgress, WorkDomainError>;
    readonly createItem: (
      actor: WorkActor,
      input: WorkItemCreateInput,
    ) => Effect.Effect<WorkItemSummary, WorkDomainError>;
    readonly updateItem: (
      actor: WorkActor,
      patch: WorkItemPatch,
    ) => Effect.Effect<WorkItemSummary, WorkDomainError>;
    readonly setStatus: (
      actor: WorkActor,
      input: WorkSetStatusInput,
    ) => Effect.Effect<WorkItemSummary, WorkDomainError>;
    readonly addComment: (
      actor: WorkActor,
      input: WorkCommentInput,
    ) => Effect.Effect<WorkCommentResult, WorkDomainError>;
    /** The page of an item's comments before a cursor `getItem` or an earlier page named. */
    readonly commentsPage: (
      actor: WorkActor,
      input: WorkCommentsPageInput,
    ) => Effect.Effect<WorkCommentsPage, WorkDomainError>;
    /**
     * Edits or deletes a comment the source's account wrote, never one Work posted: Work finds
     * those again by their text. A comment whose text Work cannot show whole is edited in the
     * source. No agent tool calls them.
     */
    readonly editComment: (
      actor: WorkActor,
      input: WorkCommentEditInput,
    ) => Effect.Effect<void, WorkDomainError>;
    readonly deleteComment: (
      actor: WorkActor,
      input: WorkCommentDeleteInput,
    ) => Effect.Effect<void, WorkDomainError>;
    /**
     * Logs the person's own time on the item. No agent tool calls it: logged time is the
     * person's record.
     */
    readonly logTime: (
      actor: WorkActor,
      input: WorkLogTimeInput,
    ) => Effect.Effect<WorkLogTimeResult, WorkDomainError>;
    readonly deleteTimeLog: (
      actor: WorkActor,
      input: WorkDeleteTimeLogInput,
    ) => Effect.Effect<void, WorkDomainError>;
    /** Replaces one of the account's own logs' time, start and note; returns the new totals. */
    readonly updateTimeLog: (
      actor: WorkActor,
      input: WorkUpdateTimeLogInput,
    ) => Effect.Effect<WorkTimeTotals, WorkDomainError>;
    /** Sets the original estimate, and the remaining one when given; returns the new totals. */
    readonly setEstimate: (
      actor: WorkActor,
      input: WorkSetEstimateInput,
    ) => Effect.Effect<WorkTimeTotals, WorkDomainError>;
    /**
     * A comment of the item whose text contains `text`, looked for through its whole comment
     * history rather than the bounded list `getItem` returns; none when no comment does. For a
     * server module that must tell whether a comment it may have posted is there; no transport
     * exposes it.
     */
    readonly findComment: (
      actor: WorkActor,
      input: { readonly ref: WorkItemRef; readonly text: string },
    ) => Effect.Effect<Option.Option<WorkComment>, WorkDomainError>;
    /**
     * Posts a thread's result on each item it is linked to, once per link, and once more for a
     * later pull request. Never fails: a failed post is tried again by a later call, once its wait
     * has passed. A run with no result record is posted only when the caller just saw it end
     * (`runEnded`). The caller checks first that no continuation of the run is pending.
     */
    readonly postThreadResults: (
      threadId: ThreadId,
      options: { readonly runEnded: boolean },
    ) => Effect.Effect<void>;
    readonly listLinks: (
      actor: WorkActor,
      query: WorkLinksQuery,
    ) => Effect.Effect<WorkLinksResult, WorkDomainError>;
    readonly setLink: (
      actor: WorkActor,
      input: WorkLinkSetInput,
    ) => Effect.Effect<WorkLinkSetResult, WorkDomainError>;
    /** Releases the result that waits on the person; the item is eligible for delivery again. */
    readonly dismissResult: (
      actor: WorkActor,
      input: WorkDismissResultInput,
    ) => Effect.Effect<void, WorkDomainError>;
    /**
     * Undoes a Dismiss: holds the item again on the result that release let go. Nothing to put back
     * (it released nothing, or newer work replaced it) is a no-op; an Undo too late fails.
     */
    readonly restoreResult: (
      actor: WorkActor,
      input: WorkRestoreResultInput,
    ) => Effect.Effect<void, WorkDomainError>;
    /**
     * Records that a linked thread's run ended and waits on the person, which holds the item from
     * automatic delivery until they act. An item already done or cancelled holds nothing. Pass the
     * item's status when it was just read; without one it is read here.
     */
    readonly holdThreadResult: (input: {
      readonly ref: WorkItemRef;
      readonly threadId: ThreadId;
      readonly runStatus: string;
      readonly at: string;
      readonly pullRequestNumber?: number | undefined;
      readonly itemStatus?: string | undefined;
      /** When the run was asked for, or the link made if later; an earlier merge closes nothing. */
      readonly closeAfter?: string | undefined;
      /** A Break down thread's run, whose result is its proposal: it never offers done. */
      readonly proposal?: boolean | undefined;
    }) => Effect.Effect<void, WorkDomainError>;
    /**
     * Another module's delivery of the item ended, which holds the item like an ended thread.
     * `close` tells the caller to set it done now: its own pull request merged, the item is open
     * and its source closes on merge. That write drops the hold; a failed one leaves it, and the
     * sweep tries again while the merged pull request shows.
     */
    readonly deliveryEnded: (input: {
      readonly ref: WorkItemRef;
      readonly outcome: "done" | "cancelled";
      /** The delivery's own pull request, and the thread that carries it when one does. */
      readonly pullRequest?:
        | { readonly number: number; readonly threadId?: ThreadId | undefined }
        | undefined;
      readonly itemStatus?: string | undefined;
      /** Why the item could not be set done, when its owner asked for it done on merge. */
      readonly markDoneFailed?: string | undefined;
    }) => Effect.Effect<{ readonly close: boolean }, WorkDomainError>;
    /**
     * A new thread or delivery started on the item: whatever waited on the person is acted on.
     * `startedThread` is the thread just started; a result its own run already left stays.
     */
    readonly clearResult: (
      ref: WorkItemRef,
      options?: { readonly startedThread: ThreadId },
    ) => Effect.Effect<void, WorkDomainError>;
    /**
     * Closes the items whose result this thread holds once a pull request of it merged: only while
     * the result waits, its source closes on merge, the item is open in the status the run left,
     * and the merge is no older than the run or the setting. Never fails: a close that did not
     * happen is logged and the result stays.
     */
    readonly closeMergedThread: (threadId: ThreadId) => Effect.Effect<void>;
    /**
     * Moves the items this thread was started on to the status their Jira source names for an
     * opened pull request, once per item and pull request. Never fails: a move that did not
     * happen is logged and recorded on the item's result.
     */
    readonly pullRequestOpened: (threadId: ThreadId) => Effect.Effect<void>;
    /**
     * Drops held results whose item reads done or cancelled now (an item never read keeps its
     * result), then tries the closes still owed. Answers the open pull requests of settled
     * threads that a close still waits on, for the caller to have read again. Never fails.
     */
    readonly sweepResults: Effect.Effect<ReadonlyArray<ThreadPullRequestKey>>;
    readonly refresh: (
      actor: WorkActor,
      input: WorkRefreshInput,
    ) => Effect.Effect<void, WorkDomainError>;
    /** The current epoch on subscribe, then every move; a subscriber refetches on each value. */
    readonly subscribeRefreshes: Stream.Stream<number>;

    /** Resolves a source for another Work module (thread start, the sync reactor). */
    readonly resolveSource: (
      sourceId: WorkSourceId,
      options?: { readonly interactive?: boolean },
    ) => Effect.Effect<ResolvedSource, WorkDomainError>;
    /** Every active source whose adapter can report changes, resolved when possible. */
    readonly watchableSources: Effect.Effect<ReadonlyArray<WatchableSource>, WorkDomainError>;
    /**
     * Reads the first page of every active source that cannot watch itself and marks the source
     * changed when the page differs from the last one read. Never fails: a source that could not
     * be read is tried again on the next call.
     */
    readonly pollSources: Effect.Effect<void>;
    /** Current summaries for linked items of one source, read without interactive reserve. */
    readonly snapshots: (
      sourceId: WorkSourceId,
      itemIds: ReadonlyArray<WorkItemId>,
    ) => Effect.Effect<ReadonlyArray<WorkItemSummary>, WorkDomainError>;
    /**
     * What a status listing shows of items: `snapshots` kept like the item cache, so a list a client
     * refetches on every delivery step asks a tracker at most once per interval. It writes nothing.
     */
    readonly currentSummaries: (
      sourceId: WorkSourceId,
      itemIds: ReadonlyArray<WorkItemId>,
    ) => Effect.Effect<ReadonlyArray<WorkItemSummary>, WorkDomainError>;
    /** Disconnects a deleted project's sources, drops their links and releases their secrets. */
    readonly retireProject: (projectId: ProjectId) => Effect.Effect<void, WorkDomainError>;
    /** Marks every Work read stale and wakes subscribers. */
    readonly bumpEpoch: Effect.Effect<void>;
    /** Marks one source's reads stale (its items changed) and wakes subscribers. */
    readonly sourceChanged: (sourceId: WorkSourceId) => Effect.Effect<void>;
    /** Wakes subscribers for a change no cached read holds, such as a link or a run outcome. */
    readonly notifyChanged: Effect.Effect<void>;
    /** The project's workspace root and repository roots; none for an unknown project. */
    readonly checkoutRoots: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<string>, WorkDomainError>;
    /** The spelling locks, caches and link rows key on; an unknown source keeps the input. */
    readonly canonicalRef: (ref: WorkItemRef) => Effect.Effect<WorkItemRef, WorkDomainError>;
    /**
     * Marks a thread launch as in flight until the scope closes. A link whose thread does not
     * exist yet is a live reservation while this holds, however long the launch takes.
     */
    readonly reserveLaunch: (threadId: ThreadId) => Effect.Effect<void, never, Scope.Scope>;
    readonly isLaunching: (threadId: ThreadId) => Effect.Effect<boolean>;
    /**
     * Moves a `todo` Markdown item set to start on launch to in progress, conditional on the item
     * the thread started from, marking the link auto-started; a Jira issue to its named start
     * status. Scope, Plan and Break down move nothing; a failed write is logged and skipped.
     * Returns whether the item moved; the caller tells the source it changed.
     */
    readonly autoStartItem: (input: {
      readonly actor: WorkActor;
      readonly source: ResolvedSource;
      readonly ref: WorkItemRef;
      readonly threadId: ThreadId;
      readonly item: WorkSourceItemDetail;
      readonly mode?: WorkThreadMode | undefined;
    }) => Effect.Effect<boolean>;
    /**
     * Moves a Markdown item back to `todo` when one of `threadIds` auto-started it, no thread
     * outside them linked it since, and the item read fresh is still exactly `in_progress`. The
     * write is conditional on that read. A first `linkLaunch` of one of `threadIds` still under
     * way skips its start, or undoes it once written. Returns whether the item moved; never fails.
     */
    readonly undoAutoStart: (input: {
      readonly ref: WorkItemRef;
      readonly threadIds: ReadonlyArray<ThreadId>;
    }) => Effect.Effect<boolean>;
    readonly proposeItems: WorkProposalMethods["proposeItems"];
    readonly readProposal: WorkProposalMethods["readProposal"];
    readonly saveProposal: WorkProposalMethods["saveProposal"];
    readonly createProposalItems: WorkProposalMethods["createProposalItems"];
    readonly closeProposal: WorkProposalMethods["closeProposal"];
    readonly deleteThreadProposals: WorkProposalMethods["deleteThreadProposals"];
    readonly proposalThreads: WorkProposalMethods["proposalThreads"];
    /**
     * Runs another module's thread launch for an item, writing the item's link (canonical ref,
     * that module's origin) first so the thread's runs always find it. A launch ending without a
     * thread removes the link; relaunching keeps the one link. `cancelled`, read once the link
     * is written, skips the item's start when the launch's work was cancelled before then.
     */
    readonly linkLaunch: <A, E>(
      input: {
        readonly ref: WorkItemRef;
        readonly threadId: ThreadId;
        readonly origin: WorkThreadLinkOrigin;
        readonly cancelled?: Effect.Effect<boolean> | undefined;
      },
      launch: Effect.Effect<A, E>,
    ) => Effect.Effect<A, E | WorkDomainError>;
  }
>()("t3/fd/work-management/WorkService") {}

/** One stable secret name per Jira site and account, so sources on one site share a token. */
export const jiraSecretName = (siteUrl: string, email: string): string => {
  const host = (() => {
    try {
      return new URL(siteUrl).host.toLowerCase();
    } catch {
      return siteUrl.trim().toLowerCase();
    }
  })();
  const digest = NodeCrypto.createHash("sha256")
    .update(`${host}\0${email.trim().toLowerCase()}`)
    .digest("hex");
  return `fd-work-jira-${digest}`;
};

/** One stable secret name per Sentry site and organization, whose sources share a token. */
const sentrySecretName = (baseUrl: string, organization: string): string => {
  const host = (() => {
    try {
      return new URL(baseUrl).host.toLowerCase();
    } catch {
      return baseUrl.trim().toLowerCase();
    }
  })();
  const digest = NodeCrypto.createHash("sha256")
    .update(`${host}\0${organization.trim().toLowerCase()}`)
    .digest("hex");
  return `fd-work-sentry-${digest}`;
};

const secretNameFor = (config: WorkSourceConfig): string | null => {
  switch (config.kind) {
    case "jira":
      return jiraSecretName(config.siteUrl, config.email);
    case "sentry":
      return sentrySecretName(config.baseUrl, config.organization);
    default:
      return null;
  }
};

const unavailable = (detail: string) => (cause: unknown) => new WorkUnavailable({ detail, cause });

const TOKEN_REMOVED: WorkSourceHealth = {
  status: "auth_required",
  message: "The API token was removed; add one to read this source.",
};

interface ReplayEntry {
  readonly at: number;
  /** Settles with the first attempt's outcome; a retry in flight waits on it. */
  readonly outcome: Deferred.Deferred<unknown, WorkDomainError>;
  /** Set once the first attempt settled; an attempt still running is never evicted. */
  settled: boolean;
}

const make = Effect.gen(function* () {
  const sources = yield* WorkSourceStore.WorkSourceStore;
  const links = yield* WorkLinkStore.WorkLinkStore;
  const results = yield* WorkItemResultStore.WorkItemResultStore;
  const proposalStore = yield* WorkProposalStore.WorkProposalStore;
  const registry = yield* WorkSourceAdapterRegistry;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const crypto = yield* SecureRandom.SecureRandom;
  const ownedLabels = yield* WorkOwnedLabels;

  // One epoch tells clients to refetch, whatever changed; the wire carries nothing more. Cached
  // reads go stale per source instead, so one source's change leaves the others' caches warm.
  const epoch = yield* SubscriptionRef.make(0);
  const notifyChanged = SubscriptionRef.update(epoch, (value) => value + 1);
  // A source's cache generation is the sum of these two counters. Both only grow, so every bump
  // gives the source a generation its older cache keys never had.
  let everySourceGeneration = 0;
  const sourceGenerations = new Map<WorkSourceId, number>();
  const cacheGeneration = (sourceId: WorkSourceId) =>
    Effect.sync(() => everySourceGeneration + (sourceGenerations.get(sourceId) ?? 0));
  const staleSource = (sourceId: WorkSourceId) => {
    sourceGenerations.set(sourceId, (sourceGenerations.get(sourceId) ?? 0) + 1);
  };
  const sourceChanged = (sourceId: WorkSourceId) =>
    Effect.suspend(() => {
      staleSource(sourceId);
      return notifyChanged;
    });
  const bumpEpoch = Effect.suspend(() => {
    everySourceGeneration += 1;
    return notifyChanged;
  });
  const health = new Map<WorkSourceId, WorkSourceHealth>();
  const replays = new Map<string, ReplayEntry>();
  const launching = new Map<ThreadId, number>();
  /**
   * A first launch's auto-start, from the link's insert until `linkLaunch` returns. An undo naming
   * the thread meanwhile withdraws it: see `linkLaunch` for why that leaves no start behind.
   */
  const pendingStarts = new Map<ThreadId, { withdrawn: boolean }>();

  const reserveLaunch: WorkService["Service"]["reserveLaunch"] = (threadId) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        launching.set(threadId, (launching.get(threadId) ?? 0) + 1);
      }),
      () =>
        Effect.sync(() => {
          const count = (launching.get(threadId) ?? 1) - 1;
          if (count > 0) launching.set(threadId, count);
          else launching.delete(threadId);
        }),
    );
  const isLaunching: WorkService["Service"]["isLaunching"] = (threadId) =>
    Effect.sync(() => launching.has(threadId));

  const adapterFor = (kind: WorkSourceConfig["kind"]) => {
    const adapter = registry.get(kind);
    return adapter === undefined
      ? Effect.fail(
          new WorkUnsupported({ detail: `Work sources of kind ${kind} are not available here.` }),
        )
      : Effect.succeed(adapter);
  };

  /** The project's primary checkout. Core guards the same way before passing a repository. */
  const projectRoot = (projectId: ProjectId) =>
    projects.get(projectId).pipe(
      Effect.mapError(unavailable("The project could not be read.")),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new WorkInvalid({ detail: "The project is not available on this environment." }),
            ),
          onSome: (project) =>
            Effect.succeed(project.repositories?.[0]?.rootPath ?? project.workspaceRoot),
        }),
      ),
    );

  const checkoutRoots: WorkService["Service"]["checkoutRoots"] = (projectId) =>
    projects.get(projectId).pipe(
      Effect.mapError(unavailable("The project could not be read.")),
      Effect.map(
        Option.match({
          onNone: () => [],
          onSome: (project) => [
            project.workspaceRoot,
            ...(project.repositories ?? []).map((repository) => repository.rootPath),
          ],
        }),
      ),
    );

  const readSecret = (name: string | null): Effect.Effect<Option.Option<string>, WorkUnavailable> =>
    name === null
      ? Effect.succeedNone
      : secrets
          .get(name)
          .pipe(
            Effect.map(Option.map((bytes) => decoder.decode(bytes))),
            Effect.mapError(unavailable("The source credential could not be read.")),
          );

  const toRuntime = (
    stored: WorkSourceStore.StoredWorkSource,
    rootPath: string,
    secret: string | undefined,
    interactive: boolean,
    repositories: ReadonlyArray<WorkSourceRepository> | undefined,
  ): WorkSourceRuntime => ({
    sourceId: stored.sourceId,
    projectId: stored.projectId,
    kind: stored.kind,
    identity: stored.identity,
    config: stored.config,
    rootPath,
    secret,
    interactive,
    ...(repositories === undefined ? {} : { repositories }),
  });

  /** A labelled Jira source's labelled siblings over the same Jira project, in any project. */
  const repositoriesOf = (stored: WorkSourceStore.StoredWorkSource) => {
    const own = stored.config.kind === "jira" ? stored.config.label : undefined;
    if (!own) return Effect.undefined;
    return sources.list().pipe(
      Effect.mapError(unavailable("Work sources could not be read.")),
      Effect.map((all) => [
        { sourceId: stored.sourceId, projectId: stored.projectId, label: own },
        ...all.flatMap((other) =>
          other.sourceId !== stored.sourceId &&
          other.kind === stored.kind &&
          other.identity === stored.identity &&
          other.config.kind === "jira" &&
          other.config.label
            ? [{ sourceId: other.sourceId, projectId: other.projectId, label: other.config.label }]
            : [],
        ),
      ]),
    );
  };

  const resolveStored: (
    stored: WorkSourceStore.StoredWorkSource,
    interactive: boolean,
  ) => Effect.Effect<ResolvedSource, WorkDomainError> = Effect.fn("WorkService.resolveStored")(
    function* (stored: WorkSourceStore.StoredWorkSource, interactive: boolean) {
      if (stored.state !== "active") {
        return yield* new WorkUnavailable({ detail: "This Work source is disconnected." });
      }
      const adapter = yield* adapterFor(stored.kind);
      const rootPath = yield* projectRoot(stored.projectId);
      const secret = Option.getOrUndefined(yield* readSecret(stored.secretName));
      const repositories = yield* repositoriesOf(stored);
      return {
        stored,
        adapter,
        runtime: toRuntime(stored, rootPath, secret, interactive, repositories),
      };
    },
  );

  const resolveSource: WorkService["Service"]["resolveSource"] = (sourceId, options) =>
    sources.get(sourceId).pipe(
      Effect.mapError(unavailable("Work sources could not be read.")),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new WorkSourceNotFound({ sourceId })),
          onSome: (stored) => resolveStored(stored, options?.interactive ?? false),
        }),
      ),
    );

  const canonicalRef: WorkService["Service"]["canonicalRef"] = (ref) =>
    sources.get(ref.sourceId).pipe(
      Effect.mapError(unavailable("Work sources could not be read.")),
      Effect.map(
        Option.match({
          onNone: () => ref,
          onSome: (stored) => {
            const itemId = canonicalItemId(stored.kind, ref.itemId);
            return itemId === ref.itemId ? ref : { sourceId: ref.sourceId, itemId };
          },
        }),
      ),
    );

  const healthOf = (sourceId: WorkSourceId): WorkSourceHealth =>
    health.get(sourceId) ?? { status: "ok" };

  const setHealth = (sourceId: WorkSourceId, next: WorkSourceHealth) =>
    Effect.suspend(() => {
      const previous = healthOf(sourceId);
      if (
        previous.status === next.status &&
        previous.retryAt === next.retryAt &&
        previous.message === next.message
      ) {
        return Effect.void;
      }
      health.set(sourceId, next);
      // Only a status change is worth a refetch: a retryAt that moves on every attempt would have
      // clients hammer a host that just asked them to back off.
      return previous.status === next.status ? Effect.void : notifyChanged;
    });

  /** Records what a source call said about the source's reachability. */
  const observed = <A>(
    sourceId: WorkSourceId,
    effect: Effect.Effect<A, WorkDomainError>,
  ): Effect.Effect<A, WorkDomainError> =>
    effect.pipe(
      Effect.tap(() => setHealth(sourceId, { status: "ok" })),
      Effect.tapError((error) => {
        switch (error._tag) {
          case "WorkUnauthenticated":
            return setHealth(sourceId, { status: "auth_required", message: error.message });
          case "WorkRateLimited":
            return setHealth(sourceId, {
              status: "rate_limited",
              message: error.message,
              ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
            });
          case "WorkUnavailable":
            return setHealth(sourceId, { status: "error", message: error.message });
          // The item changed at the source behind the cache (another tracker client, an
          // agent's own tool): drop the cached reads, so the reload a conflict asks for shows
          // the current version instead of the one the stale write was based on.
          case "WorkStale":
            return sourceChanged(sourceId);
          default:
            return Effect.void;
        }
      }),
    );

  const toWorkSource = (
    stored: WorkSourceStore.StoredWorkSource,
    adapter: WorkSourceAdapter | undefined,
  ): WorkSource => ({
    sourceId: stored.sourceId,
    projectId: stored.projectId,
    kind: stored.kind,
    identity: stored.identity,
    label: stored.label,
    config: stored.config,
    state: stored.state,
    version: stored.version,
    credential: { configured: stored.secretName !== null },
    capabilities: adapter?.capabilitiesFor?.(stored.config) ??
      adapter?.capabilities ?? {
        create: false,
        statuses: [],
        fields: [],
        comments: "none",
        transitions: false,
        people: false,
      },
    health: healthOf(stored.sourceId),
    updatedAt: stored.updatedAt,
  });

  const storeFailure = unavailable("Work storage is unavailable.");

  const listSources: WorkService["Service"]["listSources"] = Effect.fn("WorkService.listSources")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkReadScope]);
      const rows = yield* sources
        .list({
          ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
          includeDisconnected: input.includeDisconnected,
        })
        .pipe(Effect.mapError(storeFailure));
      return { sources: rows.map((stored) => toWorkSource(stored, registry.get(stored.kind))) };
    },
  );

  /** Removes a stored token nobody references any more. */
  const releaseSecret = (name: string | null) =>
    name === null
      ? Effect.void
      : sources.countActiveBySecret(name).pipe(
          Effect.mapError(storeFailure),
          Effect.flatMap((count) =>
            count > 0
              ? Effect.void
              : secrets
                  .remove(name)
                  .pipe(
                    Effect.mapError(unavailable("The source credential could not be removed.")),
                  ),
          ),
        );

  /** Drops a removed token's name from every other source that still names it. */
  const forgetSecret = (name: string, except: WorkSourceId | undefined) =>
    sources.list({ includeDisconnected: true }).pipe(
      Effect.mapError(storeFailure),
      Effect.flatMap((rows) =>
        Effect.forEach(
          rows.filter((stored) => stored.secretName === name && stored.sourceId !== except),
          (stored) =>
            Effect.suspend(() => {
              health.set(stored.sourceId, TOKEN_REMOVED);
              return sources
                .update({ sourceId: stored.sourceId, secretName: null })
                .pipe(
                  Effect.catchTags({ WorkStoreError: (error) => Effect.fail(storeFailure(error)) }),
                );
            }),
          { discard: true },
        ),
      ),
    );

  /**
   * Points every source on the token's site and account at a freshly stored token, so one
   * replacement repairs all of them, and forgets their stale authentication failures.
   */
  const adoptSecret = (name: string, except: WorkSourceId | undefined) =>
    sources.list({ includeDisconnected: true }).pipe(
      Effect.mapError(storeFailure),
      Effect.flatMap((rows) =>
        Effect.forEach(
          rows.filter(
            (stored) => stored.sourceId !== except && secretNameFor(stored.config) === name,
          ),
          (stored) =>
            Effect.suspend(() => {
              health.delete(stored.sourceId);
              return stored.secretName === name
                ? Effect.void
                : sources.update({ sourceId: stored.sourceId, secretName: name }).pipe(
                    Effect.asVoid,
                    Effect.catchTags({
                      WorkStoreError: (error) => Effect.fail(storeFailure(error)),
                    }),
                  );
            }),
          { discard: true },
        ),
      ),
    );

  const requireSource = (sourceId: WorkSourceId) =>
    sources.get(sourceId).pipe(
      Effect.mapError(storeFailure),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new WorkSourceNotFound({ sourceId })),
          onSome: (stored) => Effect.succeed(stored),
        }),
      ),
    );

  const saveSource: WorkService["Service"]["saveSource"] = Effect.fn("WorkService.saveSource")(
    function* (actor, request) {
      yield* requireGrants(actor, [AuthSettingsWriteScope]);
      const adapter = yield* adapterFor(request.config.kind);
      const previous =
        request.sourceId === undefined ? undefined : yield* requireSource(request.sourceId);
      // A client built before a setting sends no key; what is stored stays.
      const keepsClose =
        previous !== undefined &&
        previous.config.kind !== "code-quality" &&
        previous.config.closeOnMerge !== undefined &&
        request.config.kind !== "code-quality" &&
        request.config.closeOnMerge === undefined;
      const previousConfig = previous?.config;
      const keptMoves =
        previousConfig?.kind === "jira" && request.config.kind === "jira"
          ? Object.fromEntries(
              WORK_JIRA_MOVE_MOMENTS.flatMap((moment) =>
                moment in request.config || previousConfig[moment] === undefined
                  ? []
                  : [[moment, previousConfig[moment]]],
              ),
            )
          : {};
      const merged = {
        ...request.config,
        ...(keepsClose && previousConfig?.kind !== "code-quality"
          ? { closeOnMerge: previousConfig?.closeOnMerge }
          : {}),
        ...keptMoves,
        ...(previousConfig?.kind === "jira" &&
        request.config.kind === "jira" &&
        !("label" in request.config) &&
        previousConfig.label !== undefined
          ? { label: previousConfig.label }
          : {}),
        ...(previousConfig !== undefined &&
        "itemTemplate" in previousConfig &&
        !("itemTemplate" in request.config)
          ? { itemTemplate: previousConfig.itemTemplate }
          : {}),
        ...(previousConfig?.kind === "markdown" &&
        request.config.kind === "markdown" &&
        previousConfig.statuses !== undefined &&
        !("statuses" in request.config)
          ? { statuses: previousConfig.statuses }
          : {}),
        ...(previousConfig !== undefined &&
        "boardColumns" in previousConfig &&
        !("boardColumns" in request.config)
          ? { boardColumns: previousConfig.boardColumns }
          : {}),
        ...(previousConfig !== undefined &&
        "pickupStatus" in previousConfig &&
        !("pickupStatus" in request.config)
          ? { pickupStatus: previousConfig.pickupStatus }
          : {}),
      } as WorkSourceConfig;
      // An empty label or item template is how a save clears it.
      const unlabelled: WorkSourceConfig =
        merged.kind === "jira" && merged.label === ""
          ? (({ label: _cleared, ...rest }) => rest)(merged)
          : merged;
      const config: WorkSourceConfig =
        "itemTemplate" in unlabelled && unlabelled.itemTemplate === ""
          ? (({ itemTemplate: _cleared, ...rest }) => rest)(unlabelled)
          : unlabelled;
      const input = { ...request, config };
      if (previous !== undefined && previous.kind !== input.config.kind) {
        return yield* new WorkInvalid({
          detail: `A ${previous.kind} source cannot become a ${input.config.kind} source; add a new source instead.`,
        });
      }
      if (previous !== undefined && previous.projectId !== input.projectId) {
        return yield* new WorkInvalid({ detail: "The source belongs to another project." });
      }
      if (previous !== undefined && previous.state !== "active") {
        return yield* new WorkInvalid({
          detail: "The source is disconnected; restore it before changing it.",
        });
      }
      // Version and identity are checked here, before any token moves, and again by the store.
      if (
        previous !== undefined &&
        input.expectedVersion !== undefined &&
        previous.version !== input.expectedVersion
      ) {
        return yield* new WorkSourceStale({ sourceId: previous.sourceId });
      }
      const identity = adapter.identity(input.config);
      const siblings = yield* sources
        .list({ projectId: input.projectId })
        .pipe(Effect.mapError(storeFailure));
      const taken = siblings.find(
        (stored) =>
          stored.sourceId !== input.sourceId &&
          stored.kind === input.config.kind &&
          stored.identity === identity,
      );
      if (taken !== undefined) {
        return yield* new WorkConflict({ detail: `A source for ${identity} already exists.` });
      }
      // Two Markdown sources on one directory, or a nested one, would list the same files twice;
      // the store's identity index only catches the exact spelling.
      if (input.config.kind === "markdown") {
        const directory = input.config.directory;
        const overlapping = siblings.find(
          (stored) =>
            stored.sourceId !== input.sourceId &&
            stored.config.kind === "markdown" &&
            directoriesOverlap(stored.config.directory, directory),
        );
        if (overlapping !== undefined) {
          return yield* new WorkConflict({
            detail: `${overlapping.label} already covers ${overlapping.identity}.`,
          });
        }
      }
      const rootPath = yield* projectRoot(input.projectId);
      // Turning the setting on is about merges from now on: results already waiting stay for the
      // person, whatever merged while it was off.
      if (
        previous !== undefined &&
        !workSourceClosesOnMerge(previous.config) &&
        workSourceClosesOnMerge(input.config)
      ) {
        yield* results
          .deferCloses(previous.sourceId, DateTime.formatIso(yield* DateTime.now))
          .pipe(Effect.mapError(storeFailure));
      }

      // The token is shared by every source on the same site and account. A replacement is
      // tested before it is stored, so a mistyped token never displaces a working one.
      const name = secretNameFor(input.config);
      const secret =
        name === null || input.credential === "clear"
          ? undefined
          : (input.apiToken ?? Option.getOrUndefined(yield* readSecret(name)));
      // A source whose token was just cleared is knowingly unauthenticated; testing it would only
      // refuse the save the owner asked for.
      if (input.credential !== "clear") {
        yield* adapter.test({ projectId: input.projectId, config: input.config, rootPath, secret });
      }
      if (previous !== undefined && adapter.checkSave !== undefined) {
        yield* adapter.checkSave(
          toRuntime(previous, rootPath, secret, true, undefined),
          input.config,
        );
      }
      let secretName: string | null = null;
      if (name !== null) {
        if (input.credential === "clear") {
          yield* secrets
            .remove(name)
            .pipe(Effect.mapError(unavailable("The source credential could not be removed.")));
          yield* forgetSecret(name, input.sourceId);
        } else if (input.apiToken !== undefined) {
          yield* secrets
            .set(name, encoder.encode(input.apiToken))
            .pipe(Effect.mapError(unavailable("The source credential could not be stored.")));
          secretName = name;
          yield* adoptSecret(name, input.sourceId);
        } else {
          secretName = secret === undefined ? null : name;
        }
      }

      const persist: Effect.Effect<
        WorkSourceStore.StoredWorkSource,
        | WorkSourceStore.WorkStoreError
        | WorkConflict
        | WorkSourceNotFound
        | WorkSourceStale
        | WorkUnavailable
      > =
        input.sourceId === undefined
          ? crypto.uuidV4().pipe(
              Effect.flatMap((uuid) =>
                sources.insertOrRevive({
                  sourceId: WorkSourceId.make(uuid.toLowerCase()),
                  projectId: input.projectId,
                  kind: input.config.kind,
                  identity,
                  label: input.label,
                  config: input.config,
                  secretName,
                }),
              ),
            )
          : sources.update({
              sourceId: input.sourceId,
              ...(input.expectedVersion === undefined
                ? {}
                : { expectedVersion: input.expectedVersion }),
              label: input.label,
              config: input.config,
              identity,
              secretName,
            });
      const stored = yield* persist.pipe(
        Effect.catchTags({ WorkStoreError: (error) => Effect.fail(storeFailure(error)) }),
      );
      if (input.credential === "clear") health.set(stored.sourceId, TOKEN_REMOVED);
      else health.delete(stored.sourceId);
      // The row exists whether or not prepare succeeds, so subscribers hear about it either way.
      yield* adapter
        .prepare(toRuntime(stored, rootPath, secret, true, undefined))
        .pipe(Effect.ensuring(sourceChanged(stored.sourceId)));
      // A rotated account leaves its old token behind unless another source still uses it.
      if (
        previous !== undefined &&
        previous.secretName !== null &&
        previous.secretName !== stored.secretName
      ) {
        yield* releaseSecret(previous.secretName);
      }
      return toWorkSource(stored, adapter);
    },
  );

  const disconnectSource: WorkService["Service"]["disconnectSource"] = Effect.fn(
    "WorkService.disconnectSource",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthSettingsWriteScope]);
    const stored = yield* sources
      .disconnect(input.sourceId, input.expectedVersion)
      .pipe(Effect.catchTags({ WorkStoreError: (error) => Effect.fail(storeFailure(error)) }));
    yield* releaseSecret(stored.secretName);
    // A source added again comes back under this id; nothing held before may hold it then.
    yield* results.deleteBySource(stored.sourceId).pipe(Effect.mapError(storeFailure));
    health.delete(stored.sourceId);
    yield* sourceChanged(stored.sourceId);
    return toWorkSource(stored, registry.get(stored.kind));
  });

  const restoreSource: WorkService["Service"]["restoreSource"] = Effect.fn(
    "WorkService.restoreSource",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthSettingsWriteScope]);
    // A source cannot come back to a project that is gone.
    yield* projectRoot((yield* requireSource(input.sourceId)).projectId);
    const restored = yield* sources
      .restore(input.sourceId, input.expectedVersion)
      .pipe(Effect.catchTags({ WorkStoreError: (error) => Effect.fail(storeFailure(error)) }));
    // The shared token may have been released, or replaced for a sibling, while this source
    // was disconnected; it uses whatever its site and account hold now.
    const name = secretNameFor(restored.config);
    const current = name !== null && Option.isSome(yield* readSecret(name)) ? name : null;
    const stored =
      current !== restored.secretName
        ? yield* sources
            .update({ sourceId: restored.sourceId, secretName: current })
            .pipe(Effect.catchTags({ WorkStoreError: (error) => Effect.fail(storeFailure(error)) }))
        : restored;
    health.delete(stored.sourceId);
    yield* sourceChanged(stored.sourceId);
    return toWorkSource(stored, registry.get(stored.kind));
  });

  const testSource: WorkService["Service"]["testSource"] = Effect.fn("WorkService.testSource")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthSettingsWriteScope]);
      const adapter = yield* adapterFor(input.config.kind);
      const rootPath = yield* projectRoot(input.projectId);
      if (input.sourceId !== undefined) yield* requireSource(input.sourceId);
      // The token is the one for the site and account the config names; a stored row never
      // lends its token to another host.
      const stored = yield* readSecret(secretNameFor(input.config));
      const secret = input.apiToken ?? Option.getOrUndefined(stored);
      return yield* adapter
        .test({ projectId: input.projectId, config: input.config, rootPath, secret })
        .pipe(
          Effect.map((result): WorkSourceTestResult => ({
            ok: true,
            identity: result.identity,
            ...(result.message === undefined ? {} : { message: result.message }),
            ...(result.statusNames === undefined ? {} : { statusNames: result.statusNames }),
          })),
          Effect.catchTags({
            WorkInvalid: (error) => Effect.succeed({ ok: false, message: error.message }),
            WorkUnavailable: (error) => Effect.succeed({ ok: false, message: error.message }),
            WorkUnauthenticated: (error) => Effect.succeed({ ok: false, message: error.message }),
            WorkForbidden: (error) => Effect.succeed({ ok: false, message: error.message }),
            WorkUnsupported: (error) => Effect.succeed({ ok: false, message: error.message }),
            WorkRateLimited: (error) => Effect.succeed({ ok: false, message: error.message }),
          }),
        );
    },
  );

  /** Failures are not worth remembering: the next read after a fix should see it. */
  const liveFor = (ttl: Duration.Input) => (exit: Exit.Exit<unknown, unknown>) =>
    Exit.isFailure(exit) ? Duration.zero : ttl;

  // A source that cannot say who it signs in as leaves its items unmarked, as an older server would.
  const markAssignedToOther = <Item extends Pick<WorkItemSummary, "assignee">>(
    adapter: WorkSourceAdapter,
    runtime: WorkSourceRuntime,
    items: ReadonlyArray<Item>,
  ): Effect.Effect<ReadonlyArray<Item>> =>
    adapter.me === undefined || !items.some((item) => item.assignee !== null)
      ? Effect.succeed(items)
      : adapter.me(runtime).pipe(
          Effect.map((me) =>
            items.map((item) =>
              item.assignee !== null && item.assignee.id !== me
                ? { ...item, assignedToOther: true }
                : item,
            ),
          ),
          Effect.orElseSucceed(() => items),
        );

  const listCache = yield* Cache.makeWith(
    (key: string): Effect.Effect<WorkListResult, WorkDomainError> => {
      const [sourceId, query] = decodeListKey(key);
      return resolveSource(sourceId, { interactive: true }).pipe(
        Effect.flatMap(({ adapter, runtime }) => {
          if (query.parent !== undefined && adapter.listsByParent !== true) {
            return Effect.fail(
              new WorkUnsupported({ detail: "This source cannot list items by parent." }),
            );
          }
          const refused = workListQueryFilters(query).filter(
            (filter) => !(adapter.capabilities.filters ?? []).includes(filter),
          );
          return refused.length > 0
            ? Effect.fail(
                new WorkUnsupported({
                  detail: `This source cannot narrow a list by ${refused.map((filter) => LIST_FILTER_NAMES[filter]).join(" or ")}.`,
                }),
              )
            : observed(sourceId, adapter.list(runtime, query)).pipe(
                Effect.flatMap((listed) =>
                  markAssignedToOther(adapter, runtime, listed.items).pipe(
                    Effect.map((items) => (items === listed.items ? listed : { ...listed, items })),
                  ),
                ),
              );
        }),
      );
    },
    { capacity: CACHE_CAPACITY, timeToLive: liveFor(LIST_TTL) },
  );
  const itemCache = yield* Cache.makeWith(
    (key: string) => {
      const [sourceId, itemId] = decodeItemKey(key);
      return resolveSource(sourceId, { interactive: true }).pipe(
        Effect.flatMap(({ adapter, runtime }) => observed(sourceId, adapter.get(runtime, itemId))),
      );
    },
    { capacity: CACHE_CAPACITY, timeToLive: liveFor(ITEM_TTL) },
  );

  // A workflow is no answer the person waits on, so reading it never spends a host's reserve.
  const workflowCache = yield* Cache.makeWith(
    (key: string): Effect.Effect<WorkSourceWorkflow, WorkDomainError> => {
      const [sourceId] = decodeWorkflowKey(key);
      return resolveSource(sourceId, { interactive: false }).pipe(
        Effect.flatMap(({ adapter, runtime }) => {
          const priorities = adapter.priorities;
          return Effect.all(
            {
              statuses: observed(sourceId, adapter.workflow(runtime)),
              // Without its scheme a source still has a board; its items keep their own names.
              priorities:
                priorities === undefined
                  ? Effect.undefined
                  : priorities(runtime).pipe(
                      Effect.tapError((error) =>
                        Effect.logWarning("work could not read a source's priorities", error),
                      ),
                      Effect.orElseSucceed(() => undefined),
                    ),
            },
            { concurrency: "unbounded" },
          );
        }),
        Effect.map(({ statuses, priorities }) =>
          priorities === undefined ? { statuses } : { statuses, priorities },
        ),
      );
    },
    { capacity: CACHE_CAPACITY, timeToLive: liveFor(LIST_TTL) },
  );
  const workflow: WorkService["Service"]["workflow"] = Effect.fn("WorkService.workflow")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkReadScope]);
      const at = yield* cacheGeneration(input.sourceId);
      return yield* Cache.get(workflowCache, encodeWorkflowKey([input.sourceId, at]));
    },
  );

  /** The source's version methods, refused before any call where the source has no versions. */
  const versionSource = Effect.fn("WorkService.versionSource")(function* (sourceId: WorkSourceId) {
    const { adapter, runtime } = yield* resolveSource(sourceId, { interactive: true });
    const { versions: read, createVersion: create } = adapter;
    if (read === undefined || create === undefined) {
      return yield* new WorkUnsupported({ detail: "This source has no versions." });
    }
    return { runtime, read, create };
  });

  const versions: WorkService["Service"]["versions"] = Effect.fn("WorkService.versions")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkReadScope]);
      const source = yield* versionSource(input.sourceId);
      return { versions: yield* observed(input.sourceId, source.read(source.runtime)) };
    },
  );

  const creatableTypes: WorkService["Service"]["creatableTypes"] = Effect.fn(
    "WorkService.creatableTypes",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkReadScope]);
    const { adapter, runtime } = yield* resolveSource(input.sourceId, { interactive: true });
    if (adapter.creatableTypes === undefined) {
      return yield* new WorkUnsupported({ detail: "This source has no issue types to choose." });
    }
    return yield* observed(input.sourceId, adapter.creatableTypes(runtime));
  });

  const createVersion: WorkService["Service"]["createVersion"] = Effect.fn(
    "WorkService.createVersion",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkWriteScope]);
    const source = yield* versionSource(input.sourceId);
    const created = yield* observed(
      input.sourceId,
      source.create(source.runtime, { name: input.name.trim(), releaseDate: input.releaseDate }),
    );
    yield* sourceChanged(input.sourceId);
    return created;
  });

  const updateVersion: WorkService["Service"]["updateVersion"] = Effect.fn(
    "WorkService.updateVersion",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkWriteScope]);
    const { adapter, runtime } = yield* resolveSource(input.sourceId, { interactive: true });
    if (adapter.updateVersion === undefined || adapter.versions === undefined) {
      return yield* new WorkUnsupported({ detail: "This source has no versions." });
    }
    if (input.moveOpenTo !== undefined) {
      if (input.released !== true) {
        return yield* new WorkInvalid({
          detail: "Open items move only when a version is released.",
        });
      }
      const target = (yield* observed(input.sourceId, adapter.versions(runtime))).find(
        (version) => version.id === input.moveOpenTo,
      );
      if (target === undefined || target.released || target.id === input.versionId) {
        return yield* new WorkInvalid({
          detail: "Open items can move only to another unreleased version.",
        });
      }
    }
    const updated = yield* observed(
      input.sourceId,
      adapter.updateVersion(runtime, input.versionId, {
        name: input.name?.trim(),
        releaseDate: input.releaseDate,
        released: input.released,
        moveOpenTo: input.moveOpenTo,
      }),
    );
    yield* sourceChanged(input.sourceId);
    return updated;
  });

  const versionProgress: WorkService["Service"]["versionProgress"] = Effect.fn(
    "WorkService.versionProgress",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkReadScope]);
    const { adapter, runtime } = yield* resolveSource(input.sourceId, { interactive: true });
    if (adapter.versionProgress === undefined) {
      return yield* new WorkUnsupported({ detail: "This source has no versions." });
    }
    return yield* observed(input.sourceId, adapter.versionProgress(runtime, input.versionId));
  });

  /**
   * Merged after a cache, so a result recorded or dismissed, or a first link, shows on the next
   * read. `worked` comes from every stored link, settled ones too, which the project's link list
   * leaves out.
   */
  const withHeld = <Item extends Pick<WorkItemSummary, "ref" | "status" | "held" | "worked">>(
    sourceId: WorkSourceId,
    items: ReadonlyArray<Item>,
  ) =>
    Effect.all([results.listBySource(sourceId), links.listLinkedItems(sourceId)]).pipe(
      Effect.mapError(storeFailure),
      Effect.map(([rows, linked]) => {
        if (rows.length === 0 && linked.length === 0) return items;
        const held = new Map(rows.map((row) => [row.itemId, row]));
        const worked = new Set(linked);
        return items.map((item) => {
          const row = held.get(item.ref.itemId);
          const withWorked = worked.has(item.ref.itemId) ? { ...item, worked: true } : item;
          return row === undefined || isClosed(item.status)
            ? withWorked
            : { ...withWorked, held: toHeld(row) };
        });
      }),
    );

  /** Marks the to-do items Factory's queue leaves out for sitting outside its pickup status. */
  const withPickup = <Item extends Pick<WorkItemSummary, "status" | "nativeStatus">>(
    sourceId: WorkSourceId,
    items: ReadonlyArray<Item>,
  ) =>
    sources.get(sourceId).pipe(
      Effect.mapError(storeFailure),
      Effect.map((stored) => {
        if (Option.isNone(stored)) return items;
        const { config } = stored.value;
        return items.map((item) =>
          item.status === "todo" && !workItemAtPickup(config, item)
            ? { ...item, outsidePickup: true }
            : item,
        );
      }),
    );

  const listItems: WorkService["Service"]["listItems"] = Effect.fn("WorkService.listItems")(
    function* (actor, query) {
      yield* requireGrants(actor, [AuthWorkReadScope]);
      const at = yield* cacheGeneration(query.sourceId);
      const listed = yield* Cache.get(listCache, encodeListKey([query.sourceId, query, at]));
      const held = yield* withHeld(query.sourceId, listed.items);
      const items = yield* withPickup(query.sourceId, held);
      return items.every((item, index) => item === listed.items[index])
        ? listed
        : { ...listed, items };
    },
  );

  // Counts are no answer the person waits on, so they never spend a host's reserve. They are kept
  // as long as a list page, so a change no watcher reported leaves them when it leaves the list.
  const openCache = yield* Cache.makeWith(
    (key: string): Effect.Effect<WorkOpenItems, WorkDomainError> => {
      const [sourceId] = decodeWorkflowKey(key);
      return resolveSource(sourceId, { interactive: false }).pipe(
        Effect.flatMap(({ adapter, runtime }) =>
          observed(
            sourceId,
            Effect.gen(function* () {
              const items: Array<WorkItemSummary> = [];
              const seen = new Set<string>();
              let cursor: string | undefined;
              for (let page = 0; page < OPEN_PAGE_BUDGET; page += 1) {
                const listed = yield* adapter.list(runtime, {
                  sourceId,
                  statuses: OPEN_STATUSES,
                  limit: runtime.kind === "markdown" ? 100 : 50,
                  ...(cursor === undefined ? {} : { cursor }),
                });
                for (const item of listed.items) {
                  if (seen.has(item.ref.itemId)) continue;
                  seen.add(item.ref.itemId);
                  items.push(item);
                }
                if (listed.nextCursor === null) return { items, more: false };
                cursor = listed.nextCursor;
              }
              return { items, more: true };
            }),
          ).pipe(
            Effect.flatMap(({ items, more }) =>
              markAssignedToOther(adapter, runtime, items).pipe(
                Effect.map((marked) => ({ items: marked, more })),
              ),
            ),
          ),
        ),
        Effect.map(({ items, more }) => ({
          items: items.map((item) => ({
            ref: item.ref,
            status: item.status,
            labels: item.labels,
            ...(item.held === undefined ? {} : { held: item.held }),
            ...(item.assignedToOther === true ? { assignedToOther: true } : {}),
          })),
          more,
        })),
      );
    },
    { capacity: CACHE_CAPACITY, timeToLive: liveFor(LIST_TTL) },
  );
  const openItems: WorkService["Service"]["openItems"] = Effect.fn("WorkService.openItems")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkReadScope]);
      const at = yield* cacheGeneration(input.sourceId);
      const open = yield* Cache.get(openCache, encodeWorkflowKey([input.sourceId, at]));
      return { ...open, items: yield* withHeld(input.sourceId, open.items) };
    },
  );

  const toLink = (link: WorkLinkStore.StoredWorkLink): WorkThreadLink => ({
    ref: { sourceId: link.sourceId, itemId: link.itemId },
    threadId: link.threadId,
    source: link.source,
    ...(link.origin === null ? {} : { origin: link.origin }),
    linkedAt: link.linkedAt,
    ...(link.settledAt === undefined ? {} : { settledAt: link.settledAt }),
    snapshot: link.snapshot,
    run: link.run,
  });

  /** A settled link stays listed on its item while its thread is kept: not archived or deleted. */
  const keptLink = (link: WorkLinkStore.StoredWorkLink) =>
    link.settledAt === undefined
      ? Effect.succeed(true)
      : projections.getThreadShell(link.threadId).pipe(
          Effect.map(
            (shell) => shell !== null && shell.deletedAt === null && shell.archivedAt === null,
          ),
          Effect.mapError(unavailable("Thread state could not be read.")),
        );

  const getItem: WorkService["Service"]["getItem"] = Effect.fn("WorkService.getItem")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkReadScope]);
      const { adapter, runtime } = yield* resolveSource(input.ref.sourceId, { interactive: true });
      const ref = yield* canonicalRef(input.ref);
      const at = yield* cacheGeneration(ref.sourceId);
      const detail = yield* Cache.get(itemCache, encodeItemKey([ref.sourceId, ref.itemId, at]));
      const storedLinks = yield* links
        .listByItem(ref.sourceId, ref.itemId, { includeSettled: true })
        .pipe(Effect.mapError(storeFailure));
      const itemLinks = yield* Effect.filter(storedLinks, keptLink, {
        concurrency: OPEN_LINK_READ_CONCURRENCY,
      });
      const held = Option.getOrUndefined(
        yield* results.get(ref.sourceId, ref.itemId).pipe(Effect.mapError(storeFailure)),
      );
      const { scopeFingerprint: _read, ...read } = detail;
      const [marked] = yield* withPickup(ref.sourceId, [read]);
      return {
        ...read,
        ...(marked?.outsidePickup === true ? { outsidePickup: true } : {}),
        comments: markWorkPostedComments(read.comments),
        links: itemLinks.map(toLink),
        ...(storedLinks.length === 0 ? {} : { worked: true }),
        capabilities: adapter.capabilitiesFor?.(runtime.config) ?? adapter.capabilities,
        ...workItemLinkScope(detail),
        ...(held === undefined || isClosed(detail.status) ? {} : { held: toHeld(held) }),
      };
    },
  );

  const getItemParent: WorkService["Service"]["getItemParent"] = Effect.fn(
    "WorkService.getItemParent",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkReadScope]);
    const { adapter, runtime } = yield* resolveSource(input.ref.sourceId, { interactive: true });
    const ref = yield* canonicalRef(input.ref);
    if (adapter.readParent !== undefined) {
      return yield* observed(ref.sourceId, adapter.readParent(runtime, ref.itemId));
    }
    const item = yield* getItem(actor, { ref });
    if (item.parent === null) return null;
    return yield* getItem(actor, { ref: { sourceId: ref.sourceId, itemId: item.parent } }).pipe(
      Effect.map((parent): WorkSourceParentRead => ({
        body: parent.body,
        bodyTruncated: parent.bodyTruncated,
        bodyFidelity: parent.bodyFidelity,
      })),
      Effect.catchTags({
        WorkItemNotFound: () =>
          Effect.succeed({ unreadable: `This source holds no item ${item.parent}.` }),
      }),
    );
  });

  const listItemDocuments: WorkService["Service"]["listItemDocuments"] = Effect.fn(
    "WorkService.listItemDocuments",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkReadScope]);
    const { adapter, runtime } = yield* resolveSource(input.ref.sourceId, { interactive: true });
    const ref = yield* canonicalRef(input.ref);
    if (adapter.documents === undefined) return [];
    return yield* observed(
      ref.sourceId,
      adapter.documents(runtime, ref.itemId, { withParent: input.withParent }),
    );
  });

  const listChildTypes: WorkService["Service"]["listChildTypes"] = Effect.fn(
    "WorkService.listChildTypes",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkReadScope]);
    const { adapter, runtime } = yield* resolveSource(input.ref.sourceId, { interactive: true });
    if (adapter.childTypes === undefined) return undefined;
    const listed = yield* observed(
      input.ref.sourceId,
      adapter.childTypes(runtime, input.type, input.ref.itemId),
    );
    if (listed === undefined) return undefined;
    // A failed estimate check says no and keeps the types.
    const takesEstimate = yield* observed(input.ref.sourceId, listed.takesEstimate).pipe(
      Effect.orElseSucceed(() => false),
    );
    return { types: listed.types, takesEstimate };
  });

  const takesEstimate: WorkService["Service"]["takesEstimate"] = Effect.fn(
    "WorkService.takesEstimate",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkReadScope]);
    const { adapter, runtime } = yield* resolveSource(input.sourceId, { interactive: true });
    if (adapter.estimates === undefined) return undefined;
    return yield* observed(
      input.sourceId,
      adapter.estimates(runtime, { type: input.type, parent: input.parent }),
    );
  });

  const readItemDocument: WorkService["Service"]["readItemDocument"] = Effect.fn(
    "WorkService.readItemDocument",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkReadScope]);
    const { adapter, runtime } = yield* resolveSource(input.ref.sourceId, { interactive: true });
    const ref = yield* canonicalRef(input.ref);
    if (adapter.readDocument === undefined) {
      return yield* new WorkUnsupported({ detail: "This source links no pages to read." });
    }
    return yield* observed(
      ref.sourceId,
      adapter.readDocument(runtime, ref.itemId, { url: input.url, part: input.part }),
    );
  });

  const listPeople: WorkService["Service"]["listPeople"] = Effect.fn("WorkService.listPeople")(
    function* (actor, query) {
      yield* requireGrants(actor, [AuthWorkReadScope]);
      const { adapter, runtime } = yield* resolveSource(query.sourceId, { interactive: true });
      const itemId =
        query.itemId === undefined ? undefined : canonicalItemId(adapter.kind, query.itemId);
      const people = yield* observed(
        query.sourceId,
        adapter.people(runtime, itemId === undefined ? query : { ...query, itemId }),
      );
      return { people };
    },
  );

  /** Replays the stored result of a non-idempotent write retried with the same request id. */
  const replayed = Effect.fn("WorkService.replayed")(function* <A>(
    actor: WorkActor,
    operation: string,
    requestId: string | undefined,
    write: Effect.Effect<A, WorkDomainError>,
  ) {
    if (requestId === undefined) return yield* write;
    const key = `${actor.id}\0${operation}\0${requestId}`;
    const now = yield* Clock.currentTimeMillis;
    for (const [existing, entry] of replays) {
      if (now - entry.at > REQUEST_REPLAY_MS) replays.delete(existing);
    }
    const earlier = replays.get(key);
    // A retry that lands while the first attempt still runs waits for that attempt.
    if (earlier !== undefined) return (yield* Deferred.await(earlier.outcome)) as A;
    if (replays.size >= REQUEST_REPLAY_CAPACITY) {
      for (const [oldest, entry] of replays) {
        if (entry.settled) {
          replays.delete(oldest);
          break;
        }
      }
    }
    const entry: ReplayEntry = {
      at: now,
      outcome: yield* Deferred.make<unknown, WorkDomainError>(),
      settled: false,
    };
    replays.set(key, entry);
    // The bookkeeping is a finalizer: an interrupted first attempt (the client dropped) must
    // still settle its waiters and free the id, or every retry would hang on it.
    return yield* write.pipe(
      Effect.onExit((exit) =>
        Effect.suspend(() => {
          entry.settled = true;
          if (Exit.isFailure(exit)) replays.delete(key);
          const settled: Exit.Exit<unknown, WorkDomainError> =
            Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
              ? Exit.fail(
                  new WorkUnavailable({ detail: "The first attempt was cancelled; try again." }),
                )
              : exit;
          return Deferred.done(entry.outcome, settled);
        }),
      ),
    );
  });

  /** A tracker's own priority is written only where the source has a scheme, and alone. */
  const requireNativePriority = (
    adapter: WorkSourceAdapter,
    input: { readonly priority?: unknown; readonly nativePriority?: unknown },
  ) => {
    if (input.nativePriority === undefined) return Effect.void;
    if (adapter.priorities === undefined) {
      return Effect.fail(
        new WorkUnsupported({ detail: "This source has no priorities of its own." }),
      );
    }
    return input.priority === undefined
      ? Effect.void
      : Effect.fail(new WorkInvalid({ detail: "Give a priority or a native priority, not both." }));
  };

  /** The account `assignToMe` names, asked of the source only once it is checked. */
  const assignedToMe = (
    adapter: WorkSourceAdapter,
    runtime: WorkSourceRuntime,
    assignToMe: true | undefined,
    assignee: string | null | undefined,
  ): Effect.Effect<string | undefined, WorkDomainError> => {
    if (assignToMe !== true) return Effect.undefined;
    if (assignee !== undefined) {
      return Effect.fail(new WorkInvalid({ detail: "Assign the item to you or to a person." }));
    }
    if (adapter.me === undefined) {
      return Effect.fail(
        new WorkUnsupported({ detail: "This source cannot assign items to you." }),
      );
    }
    return adapter.me(runtime);
  };

  const createItem: WorkService["Service"]["createItem"] = Effect.fn("WorkService.createItem")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkWriteScope]);
      const { adapter, runtime } = yield* resolveSource(input.sourceId, { interactive: true });
      yield* requireNativePriority(adapter, input);
      if (input.type !== undefined && adapter.types !== true) {
        return yield* new WorkUnsupported({ detail: "This source has no issue types to choose." });
      }
      if (input.estimate !== undefined) {
        const problem = workEstimateProblem(input.estimate, "The");
        if (problem !== null) return yield* new WorkInvalid({ detail: problem });
        if (adapter.estimates === undefined) {
          return yield* new WorkUnsupported({ detail: "This source takes no estimates." });
        }
      }
      const { assignToMe, ...fields } = input;
      const request = Effect.map(
        assignedToMe(adapter, runtime, assignToMe, fields.assignee),
        (assignee) => (assignee === undefined ? fields : { ...fields, assignee }),
      );
      const created = yield* replayed(
        actor,
        "create",
        input.clientRequestId,
        observed(
          input.sourceId,
          Effect.flatMap(request, (create) => adapter.create(runtime, create, actor)),
        ),
      );
      yield* sourceChanged(input.sourceId);
      return created;
    },
  );

  const updateItem: WorkService["Service"]["updateItem"] = Effect.fn("WorkService.updateItem")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkWriteScope]);
      if (
        (input.title !== undefined || input.body !== undefined) &&
        input.expectedRevision === undefined
      ) {
        return yield* new WorkInvalid({
          detail: "Title and body edits need the revision they were based on.",
        });
      }
      const { adapter, runtime } = yield* resolveSource(input.ref.sourceId, { interactive: true });
      yield* requireNativePriority(adapter, input);
      if (input.fixVersions !== undefined && !adapter.capabilities.fields.includes("fixVersions")) {
        return yield* new WorkUnsupported({ detail: "This source has no versions." });
      }
      const { assignToMe, ...fields } = input;
      const assignee = yield* assignedToMe(adapter, runtime, assignToMe, fields.assignee);
      const patch = {
        ...fields,
        ...(assignee === undefined ? {} : { assignee }),
        ref: yield* canonicalRef(input.ref),
      };
      // Every reader is served a body cut at the wire cap; saving one back would drop the rest.
      if (patch.body !== undefined) {
        const current = yield* observed(patch.ref.sourceId, adapter.get(runtime, patch.ref.itemId));
        if (current.bodyTruncated) {
          return yield* new WorkUnsupported({
            detail: "The body is longer than Work can edit; change it in its source.",
          });
        }
      }
      const updated = yield* observed(patch.ref.sourceId, adapter.update(runtime, patch, actor));
      yield* sourceChanged(patch.ref.sourceId);
      return updated;
    },
  );

  const setStatus: WorkService["Service"]["setStatus"] = Effect.fn("WorkService.setStatus")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkWriteScope]);
      const { adapter, runtime } = yield* resolveSource(input.ref.sourceId, { interactive: true });
      const { releaseId, restoreRelease, comment, ...change } = input;
      if (comment !== undefined && (adapter.kind !== "jira" || comment.trim().length === 0)) {
        return yield* new WorkInvalid({
          detail:
            adapter.kind === "jira"
              ? "A comment needs some text."
              : "Only a Jira transition carries a comment.",
        });
      }
      const request = {
        ...change,
        ref: yield* canonicalRef(input.ref),
        ...(comment === undefined ? {} : { comment: attributeComment(comment, actor) }),
      };
      // An Undo puts the status and the result back together, or neither.
      if (restoreRelease !== undefined) yield* requireRestorable(request.ref, restoreRelease);
      const updated = yield* observed(
        input.ref.sourceId,
        adapter.setStatus(runtime, request, actor),
      );
      if (restoreRelease !== undefined && !isClosed(updated.status)) {
        yield* restoreReleased(request.ref, restoreRelease);
      } else if (actor.id.startsWith("session:") || isClosed(updated.status)) {
        // A person's status change is their answer to whatever waited on them, and a closed item
        // holds nothing whoever closed it. An agent moving an open item answers nothing.
        yield* releaseResult(request.ref, releaseId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("work could not release an item's held result", cause),
          ),
        );
      }
      yield* sourceChanged(input.ref.sourceId);
      return updated;
    },
  );

  const dropResult = (ref: WorkItemRef) =>
    results.remove(ref.sourceId, ref.itemId).pipe(
      Effect.mapError(storeFailure),
      Effect.flatMap((removed) => (removed ? notifyChanged : Effect.void)),
    );

  /** The person answered the result: it stops holding the item but stays for their Undo. */
  const releaseResult = (ref: WorkItemRef, releaseId: string | undefined) =>
    DateTime.now.pipe(
      Effect.flatMap((now) =>
        results.release(ref.sourceId, ref.itemId, DateTime.formatIso(now), releaseId ?? null),
      ),
      Effect.mapError(storeFailure),
      Effect.flatMap((released) => (released ? notifyChanged : Effect.void)),
    );

  /** Refuses an Undo whose release is past the window; one that released nothing passes. */
  const requireRestorable = Effect.fn("WorkService.requireRestorable")(function* (
    ref: WorkItemRef,
    releaseId: string,
  ) {
    const releasedAt = yield* results
      .releasedAt(ref.sourceId, ref.itemId, releaseId)
      .pipe(Effect.mapError(storeFailure));
    if (Option.isNone(releasedAt)) return;
    const since = DateTime.subtractDuration(yield* DateTime.now, RESULT_RESTORE_WINDOW);
    if (releasedAt.value < DateTime.formatIso(since)) {
      return yield* new WorkConflict({
        detail:
          "Undo is too late to put back the result that waited on you; act on the item again.",
      });
    }
  });

  const restoreReleased = (ref: WorkItemRef, releaseId: string) =>
    results.restore(ref.sourceId, ref.itemId, releaseId).pipe(
      Effect.mapError(storeFailure),
      Effect.flatMap((restored) => (restored ? notifyChanged : Effect.void)),
    );

  const clearResult: WorkService["Service"]["clearResult"] = Effect.fn("WorkService.clearResult")(
    function* (input, options) {
      const ref = yield* canonicalRef(input);
      if (options !== undefined) {
        const held = Option.getOrUndefined(
          yield* results.get(ref.sourceId, ref.itemId).pipe(Effect.mapError(storeFailure)),
        );
        if (
          held !== undefined &&
          held.ended !== "delivery" &&
          held.threadId === options.startedThread
        ) {
          return;
        }
      }
      yield* dropResult(ref);
    },
  );

  const dismissResult: WorkService["Service"]["dismissResult"] = Effect.fn(
    "WorkService.dismissResult",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkWriteScope]);
    yield* releaseResult(yield* canonicalRef(input.ref), input.releaseId);
  });

  const restoreResult: WorkService["Service"]["restoreResult"] = Effect.fn(
    "WorkService.restoreResult",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkWriteScope]);
    const ref = yield* canonicalRef(input.ref);
    yield* requireRestorable(ref, input.releaseId);
    yield* restoreReleased(ref, input.releaseId);
  });

  const holdResult = Effect.fn("WorkService.holdResult")(function* (input: {
    readonly ref: WorkItemRef;
    readonly ended: WorkItemResultStore.StoredWorkItemResult["ended"];
    readonly outcome: WorkHeldOutcome;
    readonly at: string;
    readonly threadId: ThreadId | null;
    readonly pullRequestNumber: number | null;
    readonly itemStatus: string | undefined;
    readonly closeAfter: string | null;
  }) {
    const ref = yield* canonicalRef(input.ref);
    // An item that cannot be read now is held: the sweep drops the result once it reads closed.
    const status =
      input.itemStatus ??
      (yield* snapshots(ref.sourceId, [ref.itemId]).pipe(
        Effect.map((read) => read[0]?.status),
        Effect.orElseSucceed(() => undefined),
      ));
    if (status !== undefined && isClosed(status)) return yield* dropResult(ref);
    yield* results
      .put({
        sourceId: ref.sourceId,
        itemId: ref.itemId,
        ended: input.ended,
        outcome: input.outcome,
        at: input.at,
        threadId: input.threadId,
        pullRequestNumber: input.pullRequestNumber,
        itemStatus: status ?? null,
        closeAfter: input.closeAfter,
      })
      .pipe(Effect.mapError(storeFailure));
    yield* notifyChanged;
  });

  const holdThreadResult: WorkService["Service"]["holdThreadResult"] = (input) =>
    holdResult({
      ref: input.ref,
      ended: input.proposal === true ? "proposal" : "thread",
      outcome: workRunOutcome(input.runStatus),
      at: input.at,
      threadId: input.threadId,
      pullRequestNumber: input.pullRequestNumber ?? null,
      itemStatus: input.itemStatus,
      closeAfter: input.closeAfter ?? input.at,
    });

  /** The source when it is set to close its items on merge and its adapter says it can. */
  const closingSource = (sourceId: WorkSourceId) =>
    sources.get(sourceId).pipe(
      Effect.mapError(storeFailure),
      Effect.map((found) => {
        const stored = Option.getOrUndefined(found);
        return stored?.state === "active" &&
          workSourceClosesOnMerge(stored.config) &&
          registry.get(stored.kind)?.capabilities.closeOnMerge === true
          ? stored
          : undefined;
      }),
    );

  /** A refusal no later attempt changes: the source will not take this close as it stands. */
  const isLastingRefusal = (cause: Cause.Cause<unknown>) => {
    const error = Cause.squash(cause);
    return (
      typeof error === "object" &&
      error !== null &&
      "_tag" in error &&
      (error._tag === "WorkConflict" ||
        error._tag === "WorkUnsupported" ||
        error._tag === "WorkInvalid" ||
        error._tag === "WorkForbidden")
    );
  };

  const { moveToNamedStatus, noteSkipped, pullRequestOpened, startJiraItem } = makeWorkStatusMoves({
    results,
    links,
    sources,
    projections,
    observed,
    resolveStored,
    sourceChanged,
    notifyChanged,
    storeFailure,
  });

  /**
   * Sets a held item done because its pull request merged. The result is the licence, read again
   * right before a write conditional on the item just read, so acting on the item meanwhile
   * cancels the close. A status other than the one the run left (someone moved the item, here or
   * in its source) or a thread linked to the item later (newer work is open) closes nothing.
   */
  const closeHeld = Effect.fn("WorkService.closeHeld")(
    function* (row: WorkItemResultStore.StoredWorkItemResult, _pullRequestNumber: number) {
      // A proposal opens no pull request of its own, so no merge answers it.
      if (row.closeRefused || row.ended === "proposal") return false;
      if (row.ended === "thread") {
        const linked = yield* links
          .listByItem(row.sourceId, row.itemId)
          .pipe(Effect.mapError(storeFailure));
        const own = linked.find((link) => link.threadId === row.threadId);
        const newer = linked.some(
          (link) =>
            link.threadId !== row.threadId &&
            (own === undefined || Date.parse(link.linkedAt) > Date.parse(own.linkedAt)),
        );
        if (newer) return false;
      }
      const stored = yield* closingSource(row.sourceId);
      if (stored === undefined) return false;
      const { adapter, runtime } = yield* resolveStored(stored, false);
      const ref = { sourceId: row.sourceId, itemId: row.itemId };
      // Read from the source, never the cache: the tracker may have closed it on the merge itself.
      const item = yield* observed(ref.sourceId, adapter.get(runtime, ref.itemId));
      if (isClosed(item.status)) {
        yield* dropResult(ref);
        return false;
      }
      const target = workJiraMoveStatus(stored.config, "mergeStatus");
      const move =
        target === undefined
          ? undefined
          : Option.getOrUndefined(
              yield* results
                .getStatusMove(ref.sourceId, ref.itemId)
                .pipe(Effect.mapError(storeFailure)),
            );
      // A named move compares the Jira status Work left, which the run's own moves change too.
      const statusLeft = move?.statusName ?? null;
      if (statusLeft === null && row.itemStatus !== null && row.itemStatus !== item.status) {
        return false;
      }
      const current = Option.getOrUndefined(
        yield* results.get(ref.sourceId, ref.itemId).pipe(Effect.mapError(storeFailure)),
      );
      if (current === undefined || current.at !== row.at || current.threadId !== row.threadId) {
        return false;
      }
      if (target !== undefined) {
        const moved = yield* moveToNamedStatus({
          source: { stored, adapter, runtime },
          ref,
          target,
          expected: statusLeft,
          actor: CLOSE_ACTOR,
          item,
        });
        if (!moved.moved) {
          // Like a refused close: asked once, and the result stays for the person.
          yield* results
            .markCloseRefused(ref.sourceId, ref.itemId)
            .pipe(Effect.mapError(storeFailure));
          yield* noteSkipped(ref, moved);
          return false;
        }
        yield* results.remove(ref.sourceId, ref.itemId).pipe(Effect.mapError(storeFailure));
        yield* sourceChanged(ref.sourceId);
        return true;
      }
      yield* observed(
        ref.sourceId,
        adapter.setStatus(
          runtime,
          { ref, status: "done", expectedRevision: item.revision },
          CLOSE_ACTOR,
        ),
      );
      yield* results.remove(ref.sourceId, ref.itemId).pipe(Effect.mapError(storeFailure));
      yield* sourceChanged(ref.sourceId);
      return true;
    },
    (effect, row, pullRequestNumber) =>
      effect.pipe(
        Effect.timeout(RESULT_POST_DEADLINE),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : (isLastingRefusal(cause)
                ? results.markCloseRefused(row.sourceId, row.itemId).pipe(Effect.ignore)
                : Effect.void
              ).pipe(
                Effect.andThen(
                  Effect.logWarning(
                    "work could not close an item whose pull request merged",
                    cause,
                  ),
                ),
                Effect.as(false),
              ),
        ),
        Effect.annotateLogs({ itemId: row.itemId, pullRequestNumber }),
      ),
  );

  /** Closes the held item when the thread its result names shows its pull request merged. */
  const closeIfMerged = Effect.fn("WorkService.closeIfMerged")(
    function* (row: WorkItemResultStore.StoredWorkItemResult) {
      if (row.threadId === null || row.closeRefused) return false;
      const shell = yield* projections.getThreadShell(row.threadId);
      const merged = shell === null ? undefined : mergedPullRequest(row, shell);
      return merged === undefined ? false : yield* closeHeld(row, merged.number);
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("work could not read a held item's thread", cause).pipe(
            Effect.as(false),
          ),
    ),
  );

  const closeMergedThread: WorkService["Service"]["closeMergedThread"] = Effect.fn(
    "WorkService.closeMergedThread",
  )(
    function* (threadId) {
      for (const row of yield* results.listByThread(threadId)) yield* closeIfMerged(row);
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("work could not read a thread's held results", cause),
    ),
  );

  const deliveryEnded: WorkService["Service"]["deliveryEnded"] = Effect.fn(
    "WorkService.deliveryEnded",
  )(function* (input) {
    const ref = yield* canonicalRef(input.ref);
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* holdResult({
      ref,
      ended: "delivery",
      outcome: input.outcome === "done" ? "finished" : "stopped",
      at,
      threadId: input.pullRequest?.threadId ?? null,
      pullRequestNumber: input.pullRequest?.number ?? null,
      itemStatus: input.itemStatus,
      // With the setting on the caller closes now, and a failed close is tried again; with it
      // off this merge is already seen, so turning the setting on later never acts on it.
      closeAfter: (yield* closingSource(ref.sourceId)) === undefined ? at : null,
    });
    if (input.markDoneFailed !== undefined) {
      yield* results
        .noteMarkDoneFailed(ref.sourceId, ref.itemId, input.markDoneFailed)
        .pipe(Effect.mapError(storeFailure));
      yield* notifyChanged;
    }
    // A delivery ends done only once its own pull request merged; the caller vouches for that.
    if (input.outcome !== "done" || input.pullRequest === undefined) return { close: false };
    const held = yield* results.get(ref.sourceId, ref.itemId).pipe(Effect.mapError(storeFailure));
    const closing = yield* closingSource(ref.sourceId);
    if (Option.isNone(held) || closing === undefined) return { close: false };
    // A named status replaces Done: Work moves the item itself, as it would a thread's.
    if (workJiraMoveStatus(closing.config, "mergeStatus") !== undefined) {
      yield* closeHeld(held.value, input.pullRequest.number);
      return { close: false };
    }
    return { close: true };
  });

  const addComment: WorkService["Service"]["addComment"] = Effect.fn("WorkService.addComment")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkWriteScope]);
      if (input.body.trim().length === 0) {
        return yield* new WorkInvalid({ detail: "A comment needs some text." });
      }
      // Agents get a shorter budget so the attribution always fits the source's line cap.
      if (isAgentActor(actor) && input.body.length > AGENT_COMMENT_MAX_CHARS) {
        return yield* new WorkInvalid({
          detail: `An agent comment may have at most ${AGENT_COMMENT_MAX_CHARS} characters.`,
        });
      }
      const { adapter, runtime } = yield* resolveSource(input.ref.sourceId, { interactive: true });
      const ref = yield* canonicalRef(input.ref);
      const body = attributeComment(input.body, actor);
      const result = yield* replayed(
        actor,
        "comment",
        input.clientRequestId,
        observed(
          ref.sourceId,
          adapter.comment(runtime, ref.itemId, body, actor, input.mentions ?? []),
        ),
      );
      yield* sourceChanged(ref.sourceId);
      return result;
    },
  );

  const commentsPage: WorkService["Service"]["commentsPage"] = Effect.fn(
    "WorkService.commentsPage",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkReadScope]);
    const { adapter, runtime } = yield* resolveSource(input.ref.sourceId, { interactive: true });
    if (adapter.commentsPage === undefined) {
      return yield* new WorkUnsupported({ detail: "This source cannot load older comments." });
    }
    const ref = yield* canonicalRef(input.ref);
    const page = yield* observed(
      ref.sourceId,
      adapter.commentsPage(runtime, ref.itemId, input.cursor),
    );
    return { ...page, comments: markWorkPostedComments(page.comments) };
  });

  /** A comment of the account's own that Work did not post, read from the source now. */
  const ownComment = Effect.fn("WorkService.ownComment")(function* (
    actor: WorkActor,
    input: { readonly ref: WorkItemRef; readonly commentId: string },
  ) {
    yield* requireGrants(actor, [AuthWorkWriteScope]);
    const { adapter, runtime } = yield* resolveSource(input.ref.sourceId, { interactive: true });
    const { readComment, editComment, deleteComment } = adapter;
    if (
      adapter.capabilities.commentEdits !== true ||
      readComment === undefined ||
      editComment === undefined ||
      deleteComment === undefined
    ) {
      return yield* new WorkUnsupported({ detail: "This source's comments are added only." });
    }
    const ref = yield* canonicalRef(input.ref);
    const comment = yield* observed(
      ref.sourceId,
      readComment(runtime, ref.itemId, input.commentId),
    );
    if (comment.mine !== true) {
      return yield* new WorkForbidden({ detail: "Only your own comments can be changed here." });
    }
    const [marked] = markWorkPostedComments([comment]);
    if (marked?.postedByWork === true) {
      return yield* new WorkForbidden({
        detail: "Work posted this comment and finds it again by its text, so it stays as posted.",
      });
    }
    return { runtime, ref, comment, editComment, deleteComment };
  });

  const editComment: WorkService["Service"]["editComment"] = Effect.fn("WorkService.editComment")(
    function* (actor, input) {
      if (input.body.trim().length === 0) {
        return yield* new WorkInvalid({ detail: "A comment needs some text." });
      }
      const own = yield* ownComment(actor, input);
      if (own.comment.partial === true) {
        return yield* new WorkUnsupported({
          detail: "Work cannot show all of this comment, so edit it in its tracker.",
        });
      }
      yield* observed(
        own.ref.sourceId,
        own.editComment(
          own.runtime,
          own.ref.itemId,
          input.commentId,
          input.body,
          input.mentions ?? [],
        ),
      );
      yield* sourceChanged(own.ref.sourceId);
    },
  );

  const deleteComment: WorkService["Service"]["deleteComment"] = Effect.fn(
    "WorkService.deleteComment",
  )(function* (actor, input) {
    const own = yield* ownComment(actor, input);
    yield* observed(
      own.ref.sourceId,
      own.deleteComment(own.runtime, own.ref.itemId, input.commentId),
    );
    yield* sourceChanged(own.ref.sourceId);
  });

  /** The source's time methods, refused before any call where the source keeps no time. */
  const timeSource = Effect.fn("WorkService.timeSource")(function* (
    actor: WorkActor,
    ref: WorkItemRef,
  ) {
    yield* requireGrants(actor, [AuthWorkWriteScope]);
    const { adapter, runtime } = yield* resolveSource(ref.sourceId, { interactive: true });
    const { logTime, deleteTimeLog, updateTimeLog, setEstimate } = adapter;
    if (
      logTime === undefined ||
      deleteTimeLog === undefined ||
      updateTimeLog === undefined ||
      setEstimate === undefined
    ) {
      return yield* new WorkUnsupported({ detail: "This source keeps no time." });
    }
    return {
      runtime,
      ref: yield* canonicalRef(ref),
      logTime,
      deleteTimeLog,
      updateTimeLog,
      setEstimate,
    };
  });

  const logTime: WorkService["Service"]["logTime"] = Effect.fn("WorkService.logTime")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkWriteScope]);
      const problem = workDurationProblem(input.duration, "The duration");
      if (problem !== null) return yield* new WorkInvalid({ detail: problem });
      const source = yield* timeSource(actor, input.ref);
      const result = yield* replayed(
        actor,
        "logTime",
        input.clientRequestId,
        observed(
          source.ref.sourceId,
          source.logTime(source.runtime, source.ref.itemId, {
            duration: input.duration,
            startedAt: input.startedAt,
            note: input.note ?? "",
          }),
        ),
      );
      yield* sourceChanged(source.ref.sourceId);
      return result;
    },
  );

  const deleteTimeLog: WorkService["Service"]["deleteTimeLog"] = Effect.fn(
    "WorkService.deleteTimeLog",
  )(function* (actor, input) {
    const source = yield* timeSource(actor, input.ref);
    yield* observed(
      source.ref.sourceId,
      source.deleteTimeLog(source.runtime, source.ref.itemId, input.logId, input.restoreRemaining),
    );
    yield* sourceChanged(source.ref.sourceId);
  });

  const updateTimeLog: WorkService["Service"]["updateTimeLog"] = Effect.fn(
    "WorkService.updateTimeLog",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkWriteScope]);
    const problem = workDurationProblem(input.duration, "The duration");
    if (problem !== null) return yield* new WorkInvalid({ detail: problem });
    const source = yield* timeSource(actor, input.ref);
    const totals = yield* observed(
      source.ref.sourceId,
      source.updateTimeLog(source.runtime, source.ref.itemId, input.logId, {
        duration: input.duration,
        startedAt: input.startedAt,
        note: input.note,
      }),
    );
    yield* sourceChanged(source.ref.sourceId);
    return totals;
  });

  const setEstimate: WorkService["Service"]["setEstimate"] = Effect.fn("WorkService.setEstimate")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkWriteScope]);
      if (input.estimate !== null) {
        const problem = workEstimateProblem(input.estimate, "The");
        if (problem !== null) return yield* new WorkInvalid({ detail: problem });
      }
      if (input.remaining !== undefined && input.remaining !== null) {
        const problem = workRemainingProblem(input.remaining);
        if (problem !== null) return yield* new WorkInvalid({ detail: problem });
      }
      const source = yield* timeSource(actor, input.ref);
      const totals = yield* observed(
        source.ref.sourceId,
        source.setEstimate(source.runtime, source.ref.itemId, input.estimate, input.remaining),
      );
      yield* sourceChanged(source.ref.sourceId);
      return totals;
    },
  );

  const findComment: WorkService["Service"]["findComment"] = Effect.fn("WorkService.findComment")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkReadScope]);
      if (input.text.trim().length === 0) {
        return yield* new WorkInvalid({ detail: "A comment lookup needs some text." });
      }
      // Read from the source, never the item cache: the caller asks because a bounded or cached
      // read cannot answer.
      const { adapter, runtime } = yield* resolveSource(input.ref.sourceId);
      const ref = yield* canonicalRef(input.ref);
      return yield* observed(ref.sourceId, adapter.findComment(runtime, ref.itemId, input.text));
    },
  );

  /**
   * The links whose result could not be posted, and when each may be tried again; a new run of
   * the thread tries at once. The link's own claim is what makes a later call owe the post; this
   * only spaces the attempts out.
   */
  const resultFailures = new Map<
    string,
    { readonly runAt: string; readonly retryAt: number; readonly wait: number }
  >();

  type CommentMarker = Pick<WorkThreadLinkResult, "claimedAt" | "postedAt">;

  /**
   * One comment, at most once: claimed in the link before it is posted and marked after. A claim
   * left without its mark is looked up by `reference` in the item's comments first.
   */
  const postOnce = Effect.fn("WorkService.postOnce")(function* (input: {
    readonly ref: WorkItemRef;
    readonly marker: CommentMarker | undefined;
    readonly reference: string;
    readonly body: string;
    readonly save: (marker: CommentMarker) => Effect.Effect<void, WorkDomainError>;
  }) {
    const { ref, marker, reference } = input;
    if (marker?.postedAt !== undefined) return;
    const now = Effect.map(DateTime.now, DateTime.formatIso);
    const claimedAt = marker?.claimedAt ?? (yield* now);
    if (marker === undefined) {
      yield* input.save({ claimedAt });
    } else {
      const found = yield* findComment(RESULT_ACTOR, { ref, text: reference }).pipe(
        Effect.timeout(RESULT_POST_DEADLINE),
      );
      if (Option.isSome(found)) return yield* input.save({ claimedAt, postedAt: yield* now });
    }
    yield* addComment(RESULT_ACTOR, {
      ref,
      body: input.body,
      clientRequestId: `${ref.sourceId}:${ref.itemId}:${reference}`,
    }).pipe(Effect.timeout(RESULT_POST_DEADLINE));
    yield* input.save({ claimedAt, postedAt: yield* now });
  });

  const postLinkResult = Effect.fn("WorkService.postLinkResult")(function* (
    link: WorkLinkStore.StoredWorkLink,
    shell: OrchestrationV2ThreadShell,
    runEnded: boolean,
  ) {
    const { run } = link;
    const key = `${link.sourceId}\0${link.itemId}\0${link.threadId}`;
    if (run === null || !threadResultDue(link, shell, runEnded)) {
      resultFailures.delete(key);
      return;
    }
    const failed = resultFailures.get(key);
    if (failed?.runAt === run.at && (yield* Clock.currentTimeMillis) < failed.retryAt) return;
    const stored = Option.getOrUndefined(
      yield* sources.get(link.sourceId).pipe(Effect.mapError(storeFailure)),
    );
    if (stored?.state !== "active" || registry.get(stored.kind)?.postsThreadResults !== true) {
      return;
    }
    const ref = { sourceId: link.sourceId, itemId: link.itemId };
    const pullRequest = threadResultPullRequest(shell);
    // A result claimed earlier keeps the pull request it was claimed with, so a comment posted
    // again after a crash says what its record says.
    const named = run.result === undefined ? pullRequest?.number : run.result.pullRequestNumber;
    let recorded = run.result;
    const save = (next: WorkThreadLinkResult) =>
      links.updateRunResult(link.sourceId, link.itemId, link.threadId, next).pipe(
        Effect.mapError(storeFailure),
        Effect.tap(() =>
          Effect.sync(() => {
            recorded = next;
          }),
        ),
      );
    const followUp = Effect.suspend(() => {
      if (recorded === undefined || named !== undefined || pullRequest === null) return Effect.void;
      const result = recorded;
      const number = result.pullRequestComment?.pullRequestNumber ?? pullRequest.number;
      return postOnce({
        ref,
        marker: result.pullRequestComment,
        reference: threadPullRequestReference(link.threadId, number),
        body: threadPullRequestComment(
          { threadId: link.threadId, title: shell.title },
          { number, url: number === pullRequest.number ? pullRequest.url : "" },
        ),
        save: (marker) =>
          save({ ...result, pullRequestComment: { ...marker, pullRequestNumber: number } }),
      });
    });
    yield* postOnce({
      ref,
      marker: run.result,
      reference: threadResultReference(link.threadId),
      body: threadResultComment({
        threadId: link.threadId,
        title: shell.title,
        status: run.status,
        pullRequest: pullRequest?.number === named ? pullRequest : null,
        errorClass: shell.lastErrorClass ?? null,
      }),
      save: (marker) =>
        save({
          ...run.result,
          ...marker,
          ...(named === undefined ? {} : { pullRequestNumber: named }),
        }),
    }).pipe(
      Effect.andThen(followUp),
      Effect.andThen(Effect.sync(() => resultFailures.delete(key))),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Clock.currentTimeMillis.pipe(
              Effect.flatMap((now) => {
                const wait =
                  failed === undefined
                    ? RESULT_RETRY_MS
                    : Math.min(failed.wait * 2, RESULT_RETRY_MAX_MS);
                // A link removed while it waited is never visited again; its entry goes here.
                for (const [other, entry] of resultFailures) {
                  if (entry.retryAt + RESULT_RETRY_MAX_MS < now) resultFailures.delete(other);
                }
                resultFailures.set(key, { runAt: run.at, retryAt: now + wait, wait });
                return Effect.logWarning(
                  "work could not post a thread's result on its item",
                  cause,
                );
              }),
            ),
      ),
      Effect.annotateLogs({ threadId: link.threadId, itemId: link.itemId }),
    );
  });

  const postThreadResults: WorkService["Service"]["postThreadResults"] = Effect.fn(
    "WorkService.postThreadResults",
  )(
    function* (threadId, { runEnded }) {
      const rows = yield* links.listByThread(threadId);
      if (rows.length === 0) return;
      const shell = yield* projections.getThreadShell(threadId);
      if (shell === null || shell.deletedAt !== null) return;
      // From claim to mark without interruption, so a stopping server finishes a post it began.
      for (const link of rows) {
        yield* Effect.uninterruptible(postLinkResult(link, shell, runEnded));
      }
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("work thread results could not be read", cause),
    ),
  );

  const isOpenThread = (threadId: WorkThreadLink["threadId"]) =>
    projections.getThreadShell(threadId).pipe(
      Effect.map(
        (shell) =>
          shell !== null &&
          shell.deletedAt === null &&
          shell.settledAt === null &&
          shell.archivedAt === null,
      ),
      Effect.mapError(unavailable("Thread state could not be read.")),
    );

  const listLinks: WorkService["Service"]["listLinks"] = Effect.fn("WorkService.listLinks")(
    function* (actor, query) {
      yield* requireGrants(actor, [AuthWorkReadScope]);
      if (query.threadId !== undefined) {
        const rows = yield* links.listByThread(query.threadId).pipe(Effect.mapError(storeFailure));
        return { links: rows.map(toLink), truncated: false };
      }
      if (query.ref !== undefined) {
        const ref = yield* canonicalRef(query.ref);
        const rows = yield* links
          .listByItem(ref.sourceId, ref.itemId)
          .pipe(Effect.mapError(storeFailure));
        return { links: rows.map(toLink), truncated: false };
      }
      if (query.projectId !== undefined) {
        const rows = yield* links
          .listByProject(query.projectId)
          .pipe(Effect.mapError(storeFailure));
        return { links: rows.map(toLink), truncated: false };
      }
      const all = yield* links.listAll(OPEN_LINKS_MAX).pipe(Effect.mapError(storeFailure));
      const open = yield* Effect.forEach(
        all.links,
        (link) => isOpenThread(link.threadId).pipe(Effect.map((open) => (open ? [link] : []))),
        { concurrency: OPEN_LINK_READ_CONCURRENCY },
      );
      return { links: open.flat().map(toLink), truncated: all.truncated };
    },
  );

  const setLink: WorkService["Service"]["setLink"] = Effect.fn("WorkService.setLink")(
    function* (actor, request) {
      yield* requireGrants(actor, [AuthWorkWriteScope]);
      const input = { ...request, ref: yield* canonicalRef(request.ref) };
      if (input.action === "unlink") {
        const removed = yield* links
          .unlink(input.ref.sourceId, input.ref.itemId, input.threadId)
          .pipe(Effect.mapError(storeFailure));
        if (removed) yield* notifyChanged;
        return { linked: false };
      }
      const { adapter, runtime } = yield* resolveSource(input.ref.sourceId, { interactive: true });
      const shell = yield* projections
        .getThreadShell(input.threadId)
        .pipe(Effect.mapError(unavailable("Thread state could not be read.")));
      if (shell === null || shell.deletedAt !== null) {
        return yield* new WorkInvalid({ detail: "The thread does not exist on this environment." });
      }
      const detail = yield* observed(input.ref.sourceId, adapter.get(runtime, input.ref.itemId));
      yield* links
        .link({
          sourceId: input.ref.sourceId,
          itemId: input.ref.itemId,
          threadId: input.threadId,
          source: isAgentActor(actor) ? "agent" : "manual",
          snapshot: {
            key: detail.key,
            title: detail.title,
            status: detail.status,
            url: detail.url,
            revision: detail.revision,
            autoStarted: false,
            ...workItemLinkScope(detail),
          },
        })
        .pipe(Effect.mapError(storeFailure));
      yield* notifyChanged;
      return { linked: true };
    },
  );

  /** Drops a reserved link whose launch ended without creating its thread. */
  const releaseUnlaunched = (ref: WorkItemRef, threadId: ThreadId) =>
    projections.getThreadShell(threadId).pipe(
      Effect.flatMap((shell) =>
        shell === null ? links.unlink(ref.sourceId, ref.itemId, threadId) : Effect.void,
      ),
      // Left for the sweep when it cannot be decided now; nothing reserves it any more.
      Effect.catchCause((cause) => Effect.logWarning("work launch reservation left", cause)),
    );

  const autoStartItem: WorkService["Service"]["autoStartItem"] = Effect.fn(
    "WorkService.autoStartItem",
  )(function* ({ actor, source, ref, threadId, item, mode }) {
    const { stored, adapter, runtime } = source;
    if (stored.config.kind === "jira") {
      if (mode !== undefined && mode !== "implement") return false;
      return yield* startJiraItem(source, ref);
    }
    // Only Markdown moves on its own; remote trackers keep their workflow. The move is
    // conditional on the item the thread was started from, so an item someone finished,
    // cancelled or changed during the launch is left alone.
    if (
      stored.config.kind !== "markdown" ||
      !stored.config.autoStart ||
      item.status !== "todo" ||
      (mode !== undefined && mode !== "implement")
    ) {
      return false;
    }
    return yield* adapter
      .setStatus(runtime, { ref, status: "in_progress", expectedRevision: item.revision }, actor)
      .pipe(
        Effect.flatMap((updated) =>
          links.updateSnapshot(ref.sourceId, ref.itemId, threadId, {
            key: updated.key,
            title: updated.title,
            status: updated.status,
            url: updated.url,
            revision: updated.revision,
            ...(mode === undefined ? {} : { mode }),
            autoStarted: true,
            // The write was conditional on the item the thread started from, and moved only
            // its status, so what the thread saw stays what it is compared with.
            ...workItemLinkScope(item),
          }),
        ),
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("work item auto-start status change skipped", cause).pipe(
            Effect.as(false),
          ),
        ),
      );
  });

  const undoAutoStart: WorkService["Service"]["undoAutoStart"] = Effect.fn(
    "WorkService.undoAutoStart",
  )(
    function* (input) {
      // Before anything yields, so a start still in flight sees it (see `linkLaunch`).
      for (const threadId of input.threadIds) {
        const pending = pendingStarts.get(threadId);
        if (pending !== undefined) pending.withdrawn = true;
      }
      const ref = yield* canonicalRef(input.ref);
      const linked = yield* links
        .listByItem(ref.sourceId, ref.itemId)
        .pipe(Effect.mapError(storeFailure));
      const own = linked.find(
        (link) => input.threadIds.includes(link.threadId) && link.snapshot.autoStarted,
      );
      if (own === undefined) return false;
      // A Work thread, or a delivery started again, linked since: that work owns the status now.
      const newer = linked.some(
        (link) =>
          !input.threadIds.includes(link.threadId) &&
          Date.parse(link.linkedAt) > Date.parse(own.linkedAt),
      );
      if (newer) return false;
      const { stored, adapter, runtime } = yield* resolveSource(ref.sourceId);
      if (stored.config.kind !== "markdown") return false;
      // Read from the source, never the cache, and not the snapshot's revision: comments and the
      // owner's edits move a Markdown item's revision after the start.
      const item = yield* observed(ref.sourceId, adapter.get(runtime, ref.itemId));
      if (item.status !== "in_progress") return false;
      yield* observed(
        ref.sourceId,
        adapter.setStatus(
          runtime,
          { ref, status: "todo", expectedRevision: item.revision },
          AUTO_START_ACTOR,
        ),
      );
      yield* sourceChanged(ref.sourceId);
      return true;
    },
    (effect, input) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("work item auto-start undo skipped", cause).pipe(Effect.as(false)),
        ),
        Effect.annotateLogs({ itemId: input.ref.itemId }),
      ),
  );

  const linkLaunch: WorkService["Service"]["linkLaunch"] = Effect.fn("WorkService.linkLaunch")(
    function* (input, launch) {
      const ref = yield* canonicalRef(input.ref);
      // Usually served by the read the caller made before preparing its launch.
      const at = yield* cacheGeneration(ref.sourceId);
      const detail = yield* Cache.get(itemCache, encodeItemKey([ref.sourceId, ref.itemId, at]));
      const reserve = links
        .link({
          sourceId: ref.sourceId,
          itemId: ref.itemId,
          threadId: input.threadId,
          source: "started",
          origin: input.origin,
          snapshot: {
            key: detail.key,
            title: detail.title,
            status: detail.status,
            url: detail.url,
            revision: detail.revision,
            autoStarted: false,
            ...workItemLinkScope(detail),
          },
        })
        .pipe(Effect.mapError(storeFailure));
      // Only the launch that inserts the link starts the item, so one start per thread.
      const pending = { withdrawn: false };
      const forget = Effect.sync(() => {
        if (pendingStarts.get(input.threadId) === pending) pendingStarts.delete(input.threadId);
      });
      // Written before the launch: the launch prepares the thread in the background, and a run
      // that ended before a later link was written would never be recorded on it. Whatever ends
      // the launch without its thread (a failure, a defect, the caller going away) removes it.
      const { launched, inserted } = yield* Effect.uninterruptibleMask((restore) =>
        reserveLaunch(input.threadId).pipe(
          Effect.andThen(reserve),
          Effect.flatMap(({ inserted }) => {
            if (inserted) pendingStarts.set(input.threadId, pending);
            return restore(launch).pipe(Effect.map((launched) => ({ launched, inserted })));
          }),
          Effect.onError(() => releaseUnlaunched(ref, input.threadId)),
          Effect.scoped,
        ),
      ).pipe(Effect.onError(() => forget));
      if (inserted) {
        // Nothing here fails a launch whose thread exists. A cancel stored before `pending` was
        // registered is read by `cancelled`. Any later one's undo marks `pending` before it yields:
        // one before this check skips the start, one while the start is written finds no
        // auto-started link so the start undoes itself, and one after undoes the link it finds.
        const cancelled = input.cancelled === undefined ? false : yield* input.cancelled;
        const moved =
          cancelled || pending.withdrawn
            ? false
            : yield* resolveSource(ref.sourceId).pipe(
                Effect.flatMap((source) =>
                  autoStartItem({
                    actor: AUTO_START_ACTOR,
                    source,
                    ref,
                    threadId: input.threadId,
                    item: detail,
                  }),
                ),
                Effect.catchCause((cause) =>
                  Effect.logWarning("work item auto-start status change skipped", cause).pipe(
                    Effect.as(false),
                  ),
                ),
                Effect.ensuring(forget),
              );
        if (moved && pending.withdrawn) {
          yield* undoAutoStart({ ref, threadIds: [input.threadId] });
        }
        yield* moved ? sourceChanged(ref.sourceId) : notifyChanged;
      }
      yield* forget;
      return launched;
    },
  );

  /** Drops the cached reads of the sources named (one, a project's, or every one). */
  const refresh: WorkService["Service"]["refresh"] = Effect.fn("WorkService.refresh")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkReadScope]);
      if (input.sourceId !== undefined) return yield* sourceChanged(input.sourceId);
      if (input.projectId === undefined) return yield* bumpEpoch;
      const rows = yield* sources
        .list({ projectId: input.projectId })
        .pipe(Effect.mapError(storeFailure));
      for (const row of rows) staleSource(row.sourceId);
      yield* notifyChanged;
    },
  );

  const watchableSources: WorkService["Service"]["watchableSources"] = sources.list().pipe(
    Effect.mapError(storeFailure),
    Effect.flatMap((rows) =>
      Effect.forEach(
        rows.filter((stored) => registry.get(stored.kind)?.watch !== undefined),
        (stored) =>
          resolveStored(stored, false).pipe(
            Effect.map((resolved): WatchableSource => ({ stored, resolved })),
            // A source whose project vanished is retired by the reactor; until then, or while
            // its token cannot be read, it stays listed without a resolution.
            Effect.orElseSucceed((): WatchableSource => ({ stored, resolved: null })),
          ),
      ),
    ),
  );

  const polledPages = new Map<WorkSourceId, string>();
  const pollSource = Effect.fn("WorkService.pollSource")(
    function* (stored: WorkSourceStore.StoredWorkSource) {
      const { sourceId } = stored;
      const { adapter, runtime } = yield* resolveStored(stored, false);
      const page = yield* observed(sourceId, adapter.list(runtime, { sourceId, limit: 100 }));
      const next = pageFingerprint(page);
      const previous = polledPages.get(sourceId);
      polledPages.set(sourceId, next);
      // The first read only records the page: nothing is known to have changed yet.
      if (previous !== undefined && previous !== next) yield* sourceChanged(sourceId);
    },
    (effect, stored) =>
      effect.pipe(
        Effect.timeout(SOURCE_POLL_DEADLINE),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logDebug("work could not poll a source", cause),
        ),
        Effect.annotateLogs({ sourceId: stored.sourceId }),
      ),
  );
  const pollSources: WorkService["Service"]["pollSources"] = sources.list().pipe(
    Effect.flatMap((rows) => {
      const polled = rows.filter(
        (stored) => stored.state === "active" && registry.get(stored.kind)?.watch === undefined,
      );
      const ids = new Set(polled.map((stored) => stored.sourceId));
      for (const sourceId of polledPages.keys())
        if (!ids.has(sourceId)) polledPages.delete(sourceId);
      return Effect.forEach(polled, pollSource, { discard: true, concurrency: 4 });
    }),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("work source poll failed", cause),
    ),
    Effect.withSpan("WorkService.pollSources"),
  );

  const snapshots: WorkService["Service"]["snapshots"] = (sourceId, itemIds) =>
    resolveSource(sourceId, { interactive: false }).pipe(
      Effect.flatMap(({ adapter, runtime }) =>
        observed(sourceId, adapter.snapshots(runtime, itemIds)),
      ),
    );

  const awaitedBy = Effect.fn("WorkService.awaitedBy")(
    function* (row: WorkItemResultStore.StoredWorkItemResult) {
      if (row.threadId === null || row.closeRefused || row.ended === "proposal") return [];
      if ((yield* closingSource(row.sourceId)) === undefined) return [];
      const shell = yield* projections.getThreadShell(row.threadId);
      return shell === null ? [] : awaitedPullRequests(row, shell);
    },
    Effect.orElseSucceed(() => []),
  );

  let sweepOffset = 0;
  const sweepResults: WorkService["Service"]["sweepResults"] = Effect.gen(function* () {
    yield* results.purgeReleased(
      DateTime.formatIso(DateTime.subtractDuration(yield* DateTime.now, RESULT_RELEASE_KEEP)),
    );
    const rows = yield* results.listAll(HELD_SWEEP_MAX, sweepOffset);
    sweepOffset = rows.length < HELD_SWEEP_MAX ? 0 : sweepOffset + HELD_SWEEP_MAX;
    const bySource = new Map<WorkSourceId, Array<WorkItemResultStore.StoredWorkItemResult>>();
    for (const row of rows) {
      const group = bySource.get(row.sourceId) ?? [];
      group.push(row);
      bySource.set(row.sourceId, group);
    }
    let dropped = 0;
    const awaited = new Map<string, ThreadPullRequestKey>();
    for (const [sourceId, group] of bySource) {
      for (let index = 0; index < group.length; index += HELD_SNAPSHOT_BATCH) {
        const batch = group.slice(index, index + HELD_SNAPSHOT_BATCH);
        // A source that cannot be read keeps its results: not read is never read as closed.
        const read = yield* snapshots(
          sourceId,
          batch.map((row) => row.itemId),
        ).pipe(Effect.orElseSucceed(() => []));
        const statuses = new Map(read.map((summary) => [summary.ref.itemId, summary.status]));
        for (const row of batch) {
          const status = statuses.get(row.itemId);
          if (status !== undefined && isClosed(status)) {
            if (yield* results.remove(row.sourceId, row.itemId)) dropped += 1;
          } else if (!(yield* closeIfMerged(row))) {
            for (const { host, repository, number } of yield* awaitedBy(row)) {
              awaited.set(`${host}/${repository}#${number}`, { host, repository, number });
            }
          }
        }
      }
    }
    if (dropped > 0) yield* notifyChanged;
    return [...awaited.values()];
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("work held result sweep failed", cause).pipe(Effect.as([])),
    ),
    Effect.withSpan("WorkService.sweepResults"),
  );

  const summariesCache = yield* Cache.makeWith(
    (key: string) => {
      const [sourceId, itemIds] = decodeSummariesKey(key);
      return snapshots(sourceId, itemIds);
    },
    { capacity: CACHE_CAPACITY, timeToLive: liveFor(ITEM_TTL) },
  );

  const currentSummaries: WorkService["Service"]["currentSummaries"] = (sourceId, itemIds) =>
    cacheGeneration(sourceId).pipe(
      Effect.flatMap((at) =>
        Cache.get(
          summariesCache,
          encodeSummariesKey([sourceId, [...new Set(itemIds)].toSorted(), at]),
        ),
      ),
    );

  const retireProject: WorkService["Service"]["retireProject"] = Effect.fn(
    "WorkService.retireProject",
  )(function* (projectId) {
    // Tombstones keep their links until their project goes; a tombstone's token is released too.
    const rows = yield* sources
      .list({ projectId, includeDisconnected: true })
      .pipe(Effect.mapError(storeFailure));
    for (const stored of rows) {
      yield* links.deleteBySource(stored.sourceId).pipe(Effect.mapError(storeFailure));
      yield* results.deleteBySource(stored.sourceId).pipe(Effect.mapError(storeFailure));
      yield* sources
        .disconnect(stored.sourceId)
        .pipe(Effect.catchTags({ WorkStoreError: (error) => Effect.fail(storeFailure(error)) }));
      yield* releaseSecret(stored.secretName);
      health.delete(stored.sourceId);
    }
    if (rows.length > 0) yield* bumpEpoch;
  });

  const proposals = makeWorkProposals({
    store: proposalStore,
    sourceProject: (sourceId) =>
      Effect.map(resolveSource(sourceId), (source) => source.stored.projectId),
    createItem,
    updateItem,
    getItem,
    takesEstimate,
    ownedLabels,
    sourceLabels: (sourceId) =>
      Effect.map(
        resolveSource(sourceId),
        (source) => source.runtime.repositories?.map((repository) => repository.label) ?? [],
      ),
    notifyChanged,
    uuid: crypto.uuidV4(),
    // Closing a Break down thread's proposal answers the result it held its item with.
    proposalClosed: (threadId) =>
      results.listByThread(threadId).pipe(
        Effect.mapError(storeFailure),
        Effect.flatMap((rows) =>
          Effect.forEach(
            rows.filter((row) => row.ended === "proposal"),
            (row) => releaseResult({ sourceId: row.sourceId, itemId: row.itemId }, undefined),
            { discard: true },
          ),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("work could not release a proposal's held result", cause),
        ),
      ),
  });

  return WorkService.of({
    ...proposals,
    listSources,
    saveSource,
    disconnectSource,
    restoreSource,
    testSource,
    listItems,
    getItem,
    getItemParent,
    listItemDocuments,
    listChildTypes,
    takesEstimate,
    readItemDocument,
    listPeople,
    workflow,
    versions,
    creatableTypes,
    createVersion,
    updateVersion,
    versionProgress,
    openItems,
    createItem,
    updateItem,
    setStatus,
    addComment,
    commentsPage,
    editComment,
    deleteComment,
    logTime,
    deleteTimeLog,
    updateTimeLog,
    setEstimate,
    findComment,
    postThreadResults,
    listLinks,
    setLink,
    dismissResult,
    restoreResult,
    holdThreadResult,
    deliveryEnded,
    clearResult,
    closeMergedThread,
    pullRequestOpened,
    sweepResults,
    refresh,
    subscribeRefreshes: SubscriptionRef.changes(epoch),
    resolveSource,
    watchableSources,
    pollSources,
    snapshots,
    currentSummaries,
    retireProject,
    bumpEpoch,
    sourceChanged,
    notifyChanged,
    canonicalRef,
    checkoutRoots,
    reserveLaunch,
    isLaunching,
    autoStartItem,
    undoAutoStart,
    linkLaunch,
  });
});

export const layer = Layer.effect(WorkService, make);
