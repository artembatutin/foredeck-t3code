import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkComment,
  WorkCommentResult,
  WorkCommentsPage,
  WorkItemCreateInput,
  WorkItemDetail,
  WorkItemId,
  WorkItemPatch,
  WorkItemSummary,
  WorkListQuery,
  WorkListResult,
  WorkPeopleQuery,
  WorkPerson,
  WorkPersonOption,
  WorkSetStatusInput,
  WorkSourceCapabilities,
  WorkSourceConfig,
  WorkSourceId,
  WorkSourceKind,
  WorkSourceTypes,
  WorkTimeTotals,
  WorkVersion,
  WorkVersionProgress,
  WorkPriorityOption,
  WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Option from "effect/Option";
import type * as Stream from "effect/Stream";

import type { WorkActor } from "../authority.ts";
import type { WorkDomainError } from "../errors.ts";

/**
 * What an adapter needs to act on one configured source. The service resolves the project's
 * canonical root and the stored credential before every call; adapters never look those up.
 */
export interface WorkSourceRuntime {
  readonly sourceId: WorkSourceId;
  readonly projectId: ProjectId;
  readonly kind: WorkSourceKind;
  readonly identity: string;
  readonly config: WorkSourceConfig;
  /** The project's primary checkout root; Markdown resolves its directory below it. */
  readonly rootPath: string;
  /** The stored API token for remote sources, or undefined. */
  readonly secret: string | undefined;
  /** User-initiated reads may spend a host's reserve; background reads may not. */
  readonly interactive: boolean;
  /**
   * The active labelled sources of the same tracker project in any Foredeck project, this one
   * first; set only on a labelled source. Each label names the repository its tickets are for.
   */
  readonly repositories?: ReadonlyArray<WorkSourceRepository>;
}

export interface WorkSourceRepository {
  readonly sourceId: WorkSourceId;
  readonly projectId: ProjectId;
  readonly label: string;
}

/**
 * An item as the adapter reads it; the service adds thread links and source capabilities. Its
 * `body` is cut for the wire, so its `scopeFingerprint` must come from the whole body first (see
 * `workItemContentFingerprint`): only the adapter holds that.
 */
export type WorkSourceItemDetail = Omit<
  WorkItemDetail,
  "links" | "capabilities" | "scopeFingerprint"
> & { readonly scopeFingerprint: string };

/** A parent's description, or why it could not be read; the item's `parentSummary` names it. */
export type WorkSourceParentRead =
  | {
      readonly body: string;
      readonly bodyTruncated: boolean;
      readonly bodyFidelity: "exact" | "lossy";
    }
  | { readonly unreadable: string };

/** A page an item links to; `of: "parent"` when the item's parent names it. */
export interface WorkSourceDocument {
  readonly title: string;
  readonly url: string;
  readonly of?: "parent";
}

/** One cut of a linked page, as Markdown; `truncated` when a later `part` holds more. */
export interface WorkSourceDocumentRead {
  readonly title: string;
  readonly url: string;
  readonly body: string;
  readonly part: number;
  readonly truncated: boolean;
}

export interface WorkSourceTestInput {
  /** The project the source is for; a SonarQube backlog reads its connection by it. */
  readonly projectId: ProjectId;
  readonly config: WorkSourceConfig;
  readonly rootPath: string;
  readonly secret: string | undefined;
}

/**
 * One source kind. Methods take the resolved runtime and return domain errors; the service
 * owns grants, caching, epochs, links and attribution, so adapters stay about the source.
 */
export interface WorkSourceAdapter {
  readonly kind: WorkSourceKind;
  /**
   * `closeOnMerge` is the adapter's own word on whether an item of this kind can be closed from
   * here when its pull request merges; the service never infers it from the writable statuses.
   */
  readonly capabilities: WorkSourceCapabilities;
  /** What one source of the kind can do where its config changes that; `capabilities` otherwise. */
  readonly capabilitiesFor?: (config: WorkSourceConfig) => WorkSourceCapabilities;
  /**
   * Whether Work posts a linked thread's result on this kind's items by itself. Off where a
   * comment cannot be tied to the item, as on a group of SonarQube issues.
   */
  readonly postsThreadResults: boolean;
  /** The kind has native issue types a create may name; the service refuses a type elsewhere. */
  readonly types?: true;
  /** `list` honors a query's `parent`; the service refuses that query for other kinds. */
  readonly listsByParent?: true;
  /** Pure: the identity a config names, unique among a project's live sources of this kind. */
  readonly identity: (config: WorkSourceConfig) => string;
  /**
   * Validates the config (and credential) against the source without changing anything. A Jira
   * source answers with its project's status names.
   */
  readonly test: (input: WorkSourceTestInput) => Effect.Effect<
    {
      readonly identity: string;
      readonly message?: string;
      readonly statusNames?: ReadonlyArray<string>;
    },
    WorkDomainError
  >;
  /**
   * Every status the source's items can be in, in board order: to do first, then in progress,
   * done and cancelled, keeping the tracker's own order within each.
   */
  readonly workflow: (
    runtime: WorkSourceRuntime,
  ) => Effect.Effect<ReadonlyArray<WorkWorkflowStatus>, WorkDomainError>;
  /**
   * The tracker's own priorities, highest first, each with the Work level it reads as. Absent
   * where the source has no scheme and its items take Work's own levels.
   */
  readonly priorities?: (
    runtime: WorkSourceRuntime,
  ) => Effect.Effect<ReadonlyArray<WorkPriorityOption>, WorkDomainError>;
  /**
   * Refuses a save that would change `runtime`'s source to `next` while its items still need what
   * the save takes away, such as a status task files carry. Absent where nothing can be.
   */
  readonly checkSave?: (
    runtime: WorkSourceRuntime,
    next: WorkSourceConfig,
  ) => Effect.Effect<void, WorkDomainError>;
  /** Prepares a newly saved source, such as creating a Markdown directory. */
  readonly prepare: (runtime: WorkSourceRuntime) => Effect.Effect<void, WorkDomainError>;
  readonly list: (
    runtime: WorkSourceRuntime,
    query: WorkListQuery,
  ) => Effect.Effect<WorkListResult, WorkDomainError>;
  readonly get: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
  ) => Effect.Effect<WorkSourceItemDetail, WorkDomainError>;
  /**
   * The description of the parent the item's source names, read even when another project of
   * the same site holds it; null when the item has none. Absent where the service reads the
   * parent as an item of the same source.
   */
  readonly readParent?: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
  ) => Effect.Effect<WorkSourceParentRead | null, WorkDomainError>;
  /**
   * The documents the item links to, such as a Jira issue's Confluence pages, with its parent's
   * when asked. Absent where a source links none.
   */
  readonly documents?: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
    options: { readonly withParent: boolean },
  ) => Effect.Effect<ReadonlyArray<WorkSourceDocument>, WorkDomainError>;
  /**
   * The type names a child of `parent`, an item of `type`, can be created as, and a check of
   * whether the first of them that answers takes an estimate; it reuses what the listing read.
   * Undefined when the source cannot tell. Absent where a source has no types.
   */
  readonly childTypes?: (
    runtime: WorkSourceRuntime,
    type: { readonly id: string; readonly name: string },
    parent: string,
  ) => Effect.Effect<
    | {
        readonly types: ReadonlyArray<string>;
        readonly takesEstimate: Effect.Effect<boolean, WorkDomainError>;
      }
    | undefined,
    WorkDomainError
  >;
  /**
   * Whether an item created as `type` (the source's default when omitted) takes an estimate.
   * Absent where a source has no estimates; the service refuses one there.
   */
  readonly estimates?: (
    runtime: WorkSourceRuntime,
    input: { readonly type?: string | undefined; readonly parent?: string | undefined },
  ) => Effect.Effect<boolean, WorkDomainError>;
  /** The issue type names an item is created as without a parent; present where `types` is. */
  readonly creatableTypes?: (
    runtime: WorkSourceRuntime,
  ) => Effect.Effect<WorkSourceTypes, WorkDomainError>;
  /** Reads one of `documents`, refusing any URL not listed there at the time of the call. */
  readonly readDocument?: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
    input: { readonly url: string; readonly part: number },
  ) => Effect.Effect<WorkSourceDocumentRead, WorkDomainError>;
  /** The `WorkPerson` id of the account the source signs in as; absent where it has none. */
  readonly me?: (runtime: WorkSourceRuntime) => Effect.Effect<string, WorkDomainError>;
  readonly people: (
    runtime: WorkSourceRuntime,
    query: WorkPeopleQuery,
  ) => Effect.Effect<ReadonlyArray<WorkPersonOption>, WorkDomainError>;
  readonly create: (
    runtime: WorkSourceRuntime,
    input: WorkItemCreateInput,
    actor: WorkActor,
  ) => Effect.Effect<WorkItemSummary, WorkDomainError>;
  readonly update: (
    runtime: WorkSourceRuntime,
    patch: WorkItemPatch,
    actor: WorkActor,
  ) => Effect.Effect<WorkItemSummary, WorkDomainError>;
  readonly setStatus: (
    runtime: WorkSourceRuntime,
    input: WorkSetStatusInput,
    actor: WorkActor,
  ) => Effect.Effect<WorkItemSummary, WorkDomainError>;
  /**
   * `body` already carries any attribution the service adds for agent actors. Each of `mentions`
   * is written in it as `@label`; the source mentions them its own way, or leaves the text.
   */
  readonly comment: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
    body: string,
    actor: WorkActor,
    mentions?: ReadonlyArray<WorkPerson>,
  ) => Effect.Effect<WorkCommentResult, WorkDomainError>;
  /**
   * The page of the item's comments before `cursor`, oldest first, with the cursor of the page
   * before it. `get` names the first cursor in `commentsCursor`. Absent where a source cannot page.
   */
  readonly commentsPage?: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
    cursor: string,
  ) => Effect.Effect<WorkCommentsPage, WorkDomainError>;
  /**
   * One comment of the item as `get` shows it, read now; not found when it is not the item's.
   * Absent, with `editComment` and `deleteComment`, where capabilities leave out `commentEdits`.
   */
  readonly readComment?: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
    commentId: string,
  ) => Effect.Effect<WorkComment, WorkDomainError>;
  /**
   * Replaces a comment's text, with `mentions` as `comment` takes them. The service checks first
   * that it may: see `readComment`.
   */
  readonly editComment?: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
    commentId: string,
    body: string,
    mentions?: ReadonlyArray<WorkPerson>,
  ) => Effect.Effect<void, WorkDomainError>;
  readonly deleteComment?: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
    commentId: string,
  ) => Effect.Effect<void, WorkDomainError>;
  /**
   * Logs time on the item against its remaining estimate. `duration` is already in the form
   * `isWorkEstimate` takes. Absent, with the other time methods, where a source keeps
   * no time.
   */
  readonly logTime?: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
    input: { readonly duration: string; readonly startedAt: string; readonly note: string },
  ) => Effect.Effect<{ readonly logId: string }, WorkDomainError>;
  /**
   * Deletes one of the item's logs, giving its time back to the remaining estimate. A given
   * `restoreRemaining` sets the remaining estimate to it instead, or leaves none for null.
   */
  readonly deleteTimeLog?: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
    logId: string,
    restoreRemaining?: string | null,
  ) => Effect.Effect<void, WorkDomainError>;
  /**
   * Replaces one of the item's logs' time, start and note, moving the remaining estimate by the
   * difference, and returns the item's totals after it.
   */
  readonly updateTimeLog?: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
    logId: string,
    input: { readonly duration: string; readonly startedAt: string; readonly note: string },
  ) => Effect.Effect<WorkTimeTotals, WorkDomainError>;
  /**
   * Sets the item's original estimate, or clears it with null, and returns the item's totals after
   * it. A given `remaining` sets the remaining estimate as well, or clears it with null.
   */
  readonly setEstimate?: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
    estimate: string | null,
    remaining?: string | null,
  ) => Effect.Effect<WorkTimeTotals, WorkDomainError>;
  /**
   * The versions of the source's project an item can be fixed in. Absent, with `createVersion`,
   * where a source has none; such a source does not name `fixVersions` among its fields.
   */
  readonly versions?: (
    runtime: WorkSourceRuntime,
  ) => Effect.Effect<ReadonlyArray<WorkVersion>, WorkDomainError>;
  /** Creates a version in the source's project. */
  readonly createVersion?: (
    runtime: WorkSourceRuntime,
    input: { readonly name: string; readonly releaseDate?: string | undefined },
  ) => Effect.Effect<WorkVersion, WorkDomainError>;
  /**
   * Renames a version, sets or clears its release date, or releases or unreleases it; releasing
   * can move its open items to another version. Present wherever `versions` is.
   */
  readonly updateVersion?: (
    runtime: WorkSourceRuntime,
    versionId: string,
    patch: {
      readonly name?: string | undefined;
      readonly releaseDate?: string | null | undefined;
      readonly released?: boolean | undefined;
      readonly moveOpenTo?: string | undefined;
    },
  ) => Effect.Effect<WorkVersion, WorkDomainError>;
  /** How many items a version fixes and how many of them are still open. */
  readonly versionProgress?: (
    runtime: WorkSourceRuntime,
    versionId: string,
  ) => Effect.Effect<WorkVersionProgress, WorkDomainError>;
  /**
   * A comment of the item whose text contains `text`, looked for through the item's whole
   * comment history; none when no comment does. `get` returns a bounded list that can leave the
   * comment out, so only this answer tells that it is not there.
   */
  readonly findComment: (
    runtime: WorkSourceRuntime,
    itemId: WorkItemId,
    text: string,
  ) => Effect.Effect<Option.Option<WorkComment>, WorkDomainError>;
  /** Current summaries for linked items, batched; missing items are simply absent. */
  readonly snapshots: (
    runtime: WorkSourceRuntime,
    itemIds: ReadonlyArray<WorkItemId>,
  ) => Effect.Effect<ReadonlyArray<WorkItemSummary>, WorkDomainError>;
  /** Emits whenever the source may have changed; absent for sources that cannot tell. */
  readonly watch?: (runtime: WorkSourceRuntime) => Stream.Stream<void>;
}

export class WorkSourceAdapterRegistry extends Context.Service<
  WorkSourceAdapterRegistry,
  {
    readonly kinds: ReadonlyArray<WorkSourceKind>;
    readonly get: (kind: WorkSourceKind) => WorkSourceAdapter | undefined;
  }
>()("t3/fd/work-management/sources/WorkSourceAdapter/WorkSourceAdapterRegistry") {}

const makeRegistry = (
  adapters: ReadonlyArray<WorkSourceAdapter>,
): WorkSourceAdapterRegistry["Service"] => {
  const byKind = new Map(adapters.map((adapter) => [adapter.kind, adapter] as const));
  return { kinds: adapters.map((adapter) => adapter.kind), get: (kind) => byKind.get(kind) };
};

/** A registry over the given adapters; the server composes the kinds it ships. */
export const layerRegistry = (adapters: ReadonlyArray<WorkSourceAdapter>) =>
  Layer.succeed(WorkSourceAdapterRegistry, makeRegistry(adapters));
