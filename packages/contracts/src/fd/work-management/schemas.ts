import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import {
  ForwardCompatibleArray,
  ForwardCompatibleNullable,
  ForwardCompatibleOptional,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "../../baseSchemas.ts";
import { ModelSelection } from "../../modelSelection.ts";
import { RuntimeMode } from "../../providerPolicy.ts";
import { WORK_HELD_OUTCOMES } from "./waiting.ts";

/**
 * Work contracts. Nothing here imports `environment.ts`, `project.ts` or `orchestrationV2.ts`:
 * `environment.ts` imports this feature's index for the capability, so a reverse import would
 * close an ESM cycle that fails at module load. `imports.test.ts` locks that.
 */

/** Source kinds this build understands. A newer server's kinds decode as absent. */
export const WorkSourceKind = Schema.Literals([
  "markdown",
  "github",
  "jira",
  "sentry",
  "code-quality",
]);
export type WorkSourceKind = typeof WorkSourceKind.Type;

// Lowercased so a hand-edited uppercase UUID cannot pose as a second identity.
const WorkUuid = Schema.String.pipe(
  Schema.decodeTo(
    Schema.String.check(Schema.isUUID()),
    SchemaTransformation.transform<string, string>({
      decode: (value) => value.toLowerCase(),
      encode: (value) => value,
    }),
  ),
);

/** Server-minted identity of a configured source; stable across disconnect and restore. */
export const WorkSourceId = WorkUuid.pipe(Schema.brand("WorkSourceId"));
export type WorkSourceId = typeof WorkSourceId.Type;

/**
 * The source's own key for an item: `fd-7k3qa2` (Markdown frontmatter id), `123` (GitHub
 * issue number), `PROJ-12` (Jira key), `WEB-1A2` (Sentry short ID) or `cq-3f9a…` (a SonarQube
 * rule in one file). Humans and agents type it, so it is short.
 */
export const WorkItemId = Schema.String.check(
  Schema.isBetweenLength(1, 64),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
).pipe(Schema.brand("WorkItemId"));
export type WorkItemId = typeof WorkItemId.Type;

/** Canonical item identity. Titles, filenames and URLs are mutable locators. */
export const WorkItemRef = Schema.Struct({ sourceId: WorkSourceId, itemId: WorkItemId });
export type WorkItemRef = typeof WorkItemRef.Type;

/** `<sourceId>:<itemId>`, the one-string form for route params, prompts and tool inputs. */
export const workItemRefString = (ref: WorkItemRef): string => `${ref.sourceId}:${ref.itemId}`;

const decodeWorkItemRef = Schema.decodeUnknownOption(WorkItemRef);

/** The inverse of `workItemRefString`; undefined for anything else. */
export const parseWorkItemRefString = (value: string): WorkItemRef | undefined => {
  const at = value.indexOf(":");
  if (at <= 0) return undefined;
  const decoded = decodeWorkItemRef({ sourceId: value.slice(0, at), itemId: value.slice(at + 1) });
  return decoded._tag === "Some" ? decoded.value : undefined;
};

/**
 * A dedicated child directory of the project root as a normalized POSIX path. The server
 * still resolves it against the canonical root and rejects symlink escapes on every use.
 */
export const WorkProjectDirectory = Schema.String.check(
  Schema.isBetweenLength(1, 1024),
  Schema.makeFilter((value: string) => {
    if (/[\\\p{Cc}]/u.test(value)) return "Use forward slashes and no control characters.";
    if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
      return "Use a directory relative to the project root.";
    }
    for (const segment of value.split("/")) {
      if (segment === "" || segment === "." || segment === "..") {
        return "Use a normalized path without empty, '.' or '..' segments.";
      }
      if (segment.toLowerCase() === ".git") return "Choose a directory outside Git metadata.";
    }
    return true;
  }),
);
export type WorkProjectDirectory = typeof WorkProjectDirectory.Type;

export const WorkItemTitle = Schema.String.check(
  Schema.isBetweenLength(1, 512),
  Schema.makeFilter(
    (value: string) =>
      (value.trim().length > 0 && !/[\r\n]/.test(value)) || "Use a nonblank single-line title.",
  ),
);
export type WorkItemTitle = typeof WorkItemTitle.Type;

export const WorkSearchText = Schema.String.check(Schema.isMaxLength(2000));

/**
 * Close the item when a pull request of its thread or delivery merges. A key rather than a default:
 * a save without it, from a client built before the setting, keeps what the server has stored.
 */
const closeOnMerge = Schema.optionalKey(Schema.Boolean);

export const WORK_ITEM_TEMPLATE_MAX_CHARS = 4000;
/**
 * The team's ticket format, which Break down and New item follow. Empty clears it; a missing key,
 * from a client built before the setting, keeps what the server has stored.
 */
const itemTemplate = Schema.optionalKey(
  Schema.String.check(Schema.isMaxLength(WORK_ITEM_TEMPLATE_MAX_CHARS)),
);

const WORK_NATIVE_STATUSES = ["todo", "in_progress", "done", "cancelled"] as const;

/** Statuses Work can write. `blocked` is derived from open blockers, never stored. */
export const WorkNativeStatus = Schema.Literals(WORK_NATIVE_STATUSES);
export type WorkNativeStatus = typeof WorkNativeStatus.Type;
export const isWorkNativeStatus = Schema.is(WorkNativeStatus);

export const WORK_MARKDOWN_EXTRA_STATUSES_MAX = 12;
const WORK_MARKDOWN_STATUS_ID_PATTERN = /^[a-z0-9_]{1,64}$/;

/**
 * One status a Markdown source's task files may carry: the `status` value, the name the board shows
 * and the Work status it counts as. Work's own four keep their id as their Work status.
 */
export const WorkMarkdownStatus = Schema.Struct({
  id: Schema.String.check(
    Schema.isPattern(WORK_MARKDOWN_STATUS_ID_PATTERN, {
      message: "Use lowercase letters, digits and underscores.",
    }),
  ),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  status: WorkNativeStatus,
});
export type WorkMarkdownStatus = typeof WorkMarkdownStatus.Type;

/**
 * Every status of a Markdown source in board order: Work's own four, which cannot be removed, and
 * at most `WORK_MARKDOWN_EXTRA_STATUSES_MAX` of the owner's.
 */
export const WorkMarkdownStatuses = Schema.Array(WorkMarkdownStatus).check(
  Schema.makeFilter((statuses: ReadonlyArray<WorkMarkdownStatus>) => {
    const ids = statuses.map((status) => status.id);
    if (new Set(ids).size !== ids.length) return "Each status needs its own id.";
    const builtIn = statuses.filter((status) => isWorkNativeStatus(status.id));
    if (builtIn.some((status) => status.status !== status.id)) {
      return "A built-in status counts as itself.";
    }
    if (builtIn.length !== WORK_NATIVE_STATUSES.length) {
      return "The built-in statuses cannot be removed.";
    }
    if (statuses.length - builtIn.length > WORK_MARKDOWN_EXTRA_STATUSES_MAX) {
      return `A source can have at most ${WORK_MARKDOWN_EXTRA_STATUSES_MAX} statuses of its own.`;
    }
    return true;
  }),
);

/** Per-source configuration. An API token travels separately and is never stored here. */
/**
 * The ids of the workflow statuses the Work board shows as columns. Absent or null shows them all;
 * null is how a save goes back to all, and a missing key keeps what the server has stored.
 */
const boardColumns = Schema.optionalKey(
  Schema.NullOr(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(255))).check(
      Schema.isMaxLength(500),
    ),
  ),
);
/**
 * The id of the to-do status whose items Factory's queue holds. Absent or null holds every to-do
 * status; null is how a save clears it, and a missing key keeps what the server has stored.
 */
const pickupStatus = Schema.optionalKey(
  Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(255))),
);

export const WorkMarkdownSourceConfig = Schema.Struct({
  kind: Schema.Literal("markdown"),
  directory: WorkProjectDirectory,
  /** Mark a `todo` item `in_progress` when a thread is started from it. */
  autoStart: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  closeOnMerge,
  itemTemplate,
  /**
   * The statuses task files may carry, in board order. Absent means Work's own four; a missing
   * key, from a client built before the setting, keeps what the server has stored.
   */
  statuses: Schema.optionalKey(WorkMarkdownStatuses),
  boardColumns,
  pickupStatus,
});
export const WorkGitHubSourceConfig = Schema.Struct({
  kind: Schema.Literal("github"),
  host: TrimmedNonEmptyString,
  owner: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  closeOnMerge,
  itemTemplate,
});
/**
 * A Jira status name Work moves an issue to at one moment. Null clears it; a missing key, from a
 * client built before the setting, keeps what the server has stored.
 */
const jiraMoveStatus = Schema.optionalKey(
  Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(255))),
);
export const WorkJiraSourceConfig = Schema.Struct({
  kind: Schema.Literal("jira"),
  siteUrl: TrimmedNonEmptyString,
  projectKey: TrimmedNonEmptyString,
  email: TrimmedNonEmptyString,
  closeOnMerge,
  /** Where an issue moves when an Implement thread or a delivery starts on it. */
  startStatus: jiraMoveStatus,
  /** Where an issue moves when a pull request of its thread or delivery opens. */
  pullRequestStatus: jiraMoveStatus,
  /** Where close on merge moves an issue instead of Done. */
  mergeStatus: jiraMoveStatus,
  /**
   * The one label of this source's issues: lists ask for it and creates add it. Empty clears it;
   * a missing key, from a client built before the setting, keeps what the server has stored.
   */
  label: Schema.optionalKey(
    TrimmedString.check(
      Schema.isMaxLength(255),
      Schema.makeFilter(
        (value: string) => !/\s/.test(value.trim()) || "Use one Jira label without spaces.",
      ),
    ),
  ),
  itemTemplate,
  boardColumns,
  pickupStatus,
});
export type WorkJiraSourceConfig = typeof WorkJiraSourceConfig.Type;
export const WorkSentrySourceConfig = Schema.Struct({
  kind: Schema.Literal("sentry"),
  /** `https://sentry.io`, a regional host such as `https://de.sentry.io`, or a self-hosted site. */
  baseUrl: TrimmedNonEmptyString.pipe(
    Schema.withDecodingDefault(Effect.succeed("https://sentry.io")),
  ),
  organization: TrimmedNonEmptyString,
  projects: Schema.Array(TrimmedNonEmptyString).check(Schema.isBetweenLength(1, 20)),
  /** A Sentry issue search; a list's own status filter replaces its `is:` terms. */
  query: Schema.String.check(Schema.isMaxLength(1000)).pipe(
    Schema.withDecodingDefault(Effect.succeed("is:unresolved")),
  ),
  environment: Schema.optionalKey(TrimmedNonEmptyString),
  /** Cut from the front of stack frame paths, so they name files of the repository. */
  stripPathPrefix: Schema.optionalKey(TrimmedNonEmptyString),
  closeOnMerge,
});
export const WORK_CODE_QUALITY_SEVERITIES = ["BLOCKER", "HIGH", "MEDIUM", "LOW", "INFO"] as const;
export const WORK_CODE_QUALITY_SOFTWARE_QUALITIES = [
  "SECURITY",
  "RELIABILITY",
  "MAINTAINABILITY",
] as const;
/**
 * A filtered backlog of the main branch's SonarQube issues. It names no server or token: both are
 * the project's code quality connection. An empty list filters nothing.
 */
export const WorkCodeQualitySourceConfig = Schema.Struct({
  kind: Schema.Literal("code-quality"),
  severities: Schema.Array(Schema.Literals(WORK_CODE_QUALITY_SEVERITIES)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  softwareQualities: Schema.Array(Schema.Literals(WORK_CODE_QUALITY_SOFTWARE_QUALITIES)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** `<repository>:<rule>`, as SonarQube writes a rule's key. */
  ruleKeys: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(200)))
    .check(Schema.isMaxLength(50))
    .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** A directory, or a glob with `*` and `**`, that an issue's file must match. */
  pathFilter: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
});
export const WorkSourceConfig = Schema.Union([
  WorkMarkdownSourceConfig,
  WorkGitHubSourceConfig,
  WorkJiraSourceConfig,
  WorkSentrySourceConfig,
  WorkCodeQualitySourceConfig,
]);
export type WorkSourceConfig = typeof WorkSourceConfig.Type;

export const WORK_JIRA_MOVE_MOMENTS = ["startStatus", "pullRequestStatus", "mergeStatus"] as const;
export type WorkJiraMoveMoment = (typeof WORK_JIRA_MOVE_MOMENTS)[number];

/** The Jira status a source names for a moment; undefined for none and for other kinds. */
export const workJiraMoveStatus = (
  config: WorkSourceConfig,
  moment: WorkJiraMoveMoment,
): string | undefined => (config.kind === "jira" ? (config[moment] ?? undefined) : undefined);

/** The item template a source carries; undefined for none, a blank one and kinds without it. */
export const workSourceItemTemplate = (config: WorkSourceConfig): string | undefined =>
  (config.kind === "markdown" || config.kind === "github" || config.kind === "jira") &&
  config.itemTemplate !== undefined &&
  config.itemTemplate.trim().length > 0
    ? config.itemTemplate
    : undefined;

/** The workflow status ids a source shows as board columns; null shows them all. */
export const workSourceBoardColumns = (config: WorkSourceConfig): ReadonlyArray<string> | null =>
  config.kind === "markdown" || config.kind === "jira" ? (config.boardColumns ?? null) : null;

/** The status id a source's items wait in for Factory to pick them up; null for any to-do one. */
export const workSourcePickupStatus = (config: WorkSourceConfig): string | null =>
  config.kind === "markdown" || config.kind === "jira" ? (config.pickupStatus ?? null) : null;

/** Whether an item sits where its source's Factory pickup takes items from. */
export const workItemAtPickup = (
  config: WorkSourceConfig,
  item: { readonly status: WorkStatus; readonly nativeStatus: { readonly id: string } | null },
): boolean => {
  const pickup = workSourcePickupStatus(config);
  return pickup === null || (item.nativeStatus?.id ?? item.status) === pickup;
};

/** Whether a source is set to close its items on merge. Off unless saved on; never for SonarQube. */
export const workSourceClosesOnMerge = (config: WorkSourceConfig): boolean =>
  config.kind !== "code-quality" && config.closeOnMerge === true;

/**
 * A literal set a newer server may grow: a value this build does not know decodes as
 * `fallback` instead of failing the payload around it. Encoding is unchanged.
 */
const literalsOr = <const L extends ReadonlyArray<string>>(literals: L, fallback: L[number]) => {
  const known = Schema.is(Schema.Literals(literals));
  return Schema.String.pipe(
    Schema.decodeTo(
      Schema.Literals(literals),
      SchemaTransformation.transform<L[number], string>({
        decode: (value) => (known(value) ? value : fallback),
        encode: (value) => value,
      }),
    ),
  );
};

/**
 * A list of literals a newer server may add to: members this build does not know are left out.
 * Plain strings on the wire, so it nests inside a forward-compatible list element (where nested
 * `ForwardCompatibleArray` holes would drop the whole element).
 */
const knownLiterals = <const L extends ReadonlyArray<string>>(literals: L) => {
  const known = Schema.is(Schema.Literals(literals));
  return Schema.Array(Schema.String).pipe(
    Schema.decodeTo(
      Schema.Array(Schema.Literals(literals)),
      SchemaTransformation.transform<ReadonlyArray<L[number]>, ReadonlyArray<string>>({
        decode: (values) => values.filter(known),
        encode: (values) => values,
      }),
    ),
  );
};

/** A health this build does not know reads as a generic error the owner can look into. */
export const WorkSourceHealthStatus = literalsOr(
  ["ok", "auth_required", "rate_limited", "error"],
  "error",
);
export type WorkSourceHealthStatus = typeof WorkSourceHealthStatus.Type;

export const WorkSourceHealth = Schema.Struct({
  status: WorkSourceHealthStatus,
  message: Schema.optionalKey(Schema.String),
  retryAt: Schema.optionalKey(IsoDateTime),
});
export type WorkSourceHealth = typeof WorkSourceHealth.Type;

const WORK_ITEM_FIELDS = [
  "title",
  "body",
  "priority",
  "labels",
  "assignee",
  "parent",
  "blockedBy",
  "fixVersions",
] as const;
const WORK_LIST_FILTERS = ["assignee", "type", "status", "version"] as const;

/**
 * An item's observed status. A value this build does not know decodes as read-only
 * `unknown`, never as done; check writability with `isWorkNativeStatus`.
 */
export const WorkStatus = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Literals([...WORK_NATIVE_STATUSES, "unknown"]),
    SchemaTransformation.transform<WorkNativeStatus | "unknown", string>({
      decode: (value) => (isWorkNativeStatus(value) ? value : "unknown"),
      encode: (value) => value,
    }),
  ),
);
export type WorkStatus = typeof WorkStatus.Type;

/**
 * A status a list can ask for: a native one, or `unknown` for items whose status cannot be read
 * (an invalid task file), which are still open and must stay listed so they can be fixed.
 */
export const WorkListStatus = Schema.Literals([...WORK_NATIVE_STATUSES, "unknown"]);
export type WorkListStatus = typeof WorkListStatus.Type;

export const WorkPriority = Schema.Literals(["high", "medium", "low"]);
export type WorkPriority = typeof WorkPriority.Type;

/** A tracker's own priority, such as Jira's Blocker, by the id it writes and the name it shows. */
export const WorkNativePriority = Schema.Struct({ id: Schema.String, name: Schema.String });
export type WorkNativePriority = typeof WorkNativePriority.Type;

/** One priority of a source's scheme, with the Work level it sorts and filters as. */
export const WorkPriorityOption = Schema.Struct({
  ...WorkNativePriority.fields,
  level: WorkPriority,
});
export type WorkPriorityOption = typeof WorkPriorityOption.Type;

/**
 * A person as the source names them: a GitHub login, a Jira account id, a Sentry `user:<id>`, free
 * text for Markdown.
 */
export const WorkPerson = Schema.Struct({ id: Schema.String, label: Schema.String });
export type WorkPerson = typeof WorkPerson.Type;

/**
 * People a comment mentions, each written in its body as `@` and their label. A source turns
 * each into its own mention; one whose `@label` is not in the body is ignored.
 */
export const WorkMentions = Schema.Array(WorkPerson).check(Schema.isMaxLength(50));
export type WorkMentions = typeof WorkMentions.Type;

export const WorkItemField = Schema.Literals(WORK_ITEM_FIELDS);
export type WorkItemField = typeof WorkItemField.Type;

/**
 * A narrowing a list can ask for beyond statuses, labels and `assignee: me`: `assignee` is a list's
 * `assignedTo`, `type` its `types`, `status` its `statusNames` and `version` its `fixVersions`.
 */
export const WorkListFilter = Schema.Literals(WORK_LIST_FILTERS);
export type WorkListFilter = typeof WorkListFilter.Type;

/** What a source can do, declared per adapter rather than probed. Surfaces hide the rest. */
export const WorkSourceCapabilities = Schema.Struct({
  create: Schema.Boolean,
  // Literal sets inside list payloads grow over time; an unknown member drops its entry, never
  // the source or the response.
  statuses: knownLiterals(WORK_NATIVE_STATUSES),
  fields: knownLiterals(WORK_ITEM_FIELDS),
  // A comment mode this build does not know offers no comment control rather than dropping the
  // whole source.
  comments: literalsOr(["none", "add"], "none"),
  transitions: Schema.Boolean,
  people: Schema.Boolean,
  /** The adapter can close an item when its pull request merges. Absent from older servers. */
  closeOnMerge: Schema.optionalKey(Schema.Boolean),
  /** The list filters the source applies; it refuses a list that asks for another. */
  filters: Schema.optionalKey(knownLiterals(WORK_LIST_FILTERS)),
  /**
   * The signed-in account's own comments can be edited and deleted. Its own key, not a `comments`
   * mode: a mode an older client does not know reads as `none` and takes its comment box away.
   */
  commentEdits: Schema.optionalKey(Schema.Boolean),
  /** An item can be assigned to the account the source signs in as. Absent from older servers. */
  assignToMe: Schema.optionalKey(Schema.Boolean),
});
export type WorkSourceCapabilities = typeof WorkSourceCapabilities.Type;

export const WorkSourceState = Schema.Literals(["active", "disconnected"]);
export type WorkSourceState = typeof WorkSourceState.Type;

export const WorkSource = Schema.Struct({
  sourceId: WorkSourceId,
  projectId: ProjectId,
  kind: WorkSourceKind,
  /**
   * `<directory>`, `host/owner/name`, `host/PROJECTKEY`, `host/organization/project,project` or
   * a SonarQube backlog's filter: unique among a project's live sources.
   */
  identity: Schema.String,
  label: TrimmedNonEmptyString,
  config: WorkSourceConfig,
  state: WorkSourceState,
  version: NonNegativeInt,
  credential: Schema.Struct({ configured: Schema.Boolean }),
  capabilities: WorkSourceCapabilities,
  health: WorkSourceHealth,
  updatedAt: IsoDateTime,
});
export type WorkSource = typeof WorkSource.Type;

/** A source of a kind this build cannot read is dropped, not fatal to the list. */
export const WorkSourceList = Schema.Struct({ sources: ForwardCompatibleArray(WorkSource) });
export type WorkSourceList = typeof WorkSourceList.Type;

export const WorkSourcesListInput = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  includeDisconnected: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type WorkSourcesListInput = typeof WorkSourcesListInput.Type;

export const WorkSourceSaveInput = Schema.Struct({
  /** Absent creates (or revives a disconnected source with the same identity). */
  sourceId: Schema.optionalKey(WorkSourceId),
  projectId: ProjectId,
  label: TrimmedNonEmptyString,
  config: WorkSourceConfig,
  /** Write-only: stored on the server, never returned. */
  apiToken: Schema.optionalKey(TrimmedNonEmptyString),
  /** Removes the stored token for every source sharing it. */
  credential: Schema.optionalKey(Schema.Literal("clear")),
  expectedVersion: Schema.optionalKey(NonNegativeInt),
}).check(
  Schema.makeFilter((input) =>
    input.apiToken !== undefined && input.credential !== undefined
      ? "Give a new token or clear the stored one, not both."
      : true,
  ),
);
export type WorkSourceSaveInput = typeof WorkSourceSaveInput.Type;

export const WorkSourceRefInput = Schema.Struct({
  sourceId: WorkSourceId,
  expectedVersion: Schema.optionalKey(NonNegativeInt),
});
export type WorkSourceRefInput = typeof WorkSourceRefInput.Type;

export const WorkSourceTestInput = Schema.Struct({
  projectId: ProjectId,
  /** An existing source whose stored token applies when none is given. */
  sourceId: Schema.optionalKey(WorkSourceId),
  config: WorkSourceConfig,
  apiToken: Schema.optionalKey(TrimmedNonEmptyString),
});
export type WorkSourceTestInput = typeof WorkSourceTestInput.Type;

export const WorkSourceTestResult = Schema.Struct({
  ok: Schema.Boolean,
  identity: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  /** A Jira project's status names, which its source's moves may name. */
  statusNames: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type WorkSourceTestResult = typeof WorkSourceTestResult.Type;

export const WorkSourceWorkflowInput = Schema.Struct({ sourceId: WorkSourceId });
export type WorkSourceWorkflowInput = typeof WorkSourceWorkflowInput.Type;

/** A version an item can be fixed in, as its source's project keeps it. */
export const WorkVersion = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** `YYYY-MM-DD`, or null while it has none. */
  releaseDate: Schema.NullOr(Schema.String),
  released: Schema.Boolean,
  archived: Schema.Boolean,
});
export type WorkVersion = typeof WorkVersion.Type;

export const WorkSourceVersionsInput = Schema.Struct({ sourceId: WorkSourceId });
export type WorkSourceVersionsInput = typeof WorkSourceVersionsInput.Type;

export const WorkSourceVersions = Schema.Struct({ versions: ForwardCompatibleArray(WorkVersion) });
export type WorkSourceVersions = typeof WorkSourceVersions.Type;

export const WorkSourceTypesInput = Schema.Struct({ sourceId: WorkSourceId });
export type WorkSourceTypesInput = typeof WorkSourceTypesInput.Type;

/** The issue type names an item can be created as in the source without a parent. */
export const WorkSourceTypes = Schema.Struct({
  types: Schema.Array(Schema.String).check(Schema.isMaxLength(100)),
  /** The type a create that names none is posted as; absent where the source cannot say. */
  defaultType: Schema.optionalKey(Schema.String),
});
export type WorkSourceTypes = typeof WorkSourceTypes.Type;

export const WorkVersionCreateInput = Schema.Struct({
  sourceId: WorkSourceId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  releaseDate: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))),
});
export type WorkVersionCreateInput = typeof WorkVersionCreateInput.Type;

/**
 * A change to a version: its name, its release date (null clears it) and whether it is released.
 * Releasing can move the version's open items to `moveOpenTo`, another unreleased version's id.
 */
export const WorkVersionUpdateInput = Schema.Struct({
  sourceId: WorkSourceId,
  versionId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  name: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(255))),
  releaseDate: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))),
  ),
  released: Schema.optionalKey(Schema.Boolean),
  moveOpenTo: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
});
export type WorkVersionUpdateInput = typeof WorkVersionUpdateInput.Type;

export const WorkVersionProgressInput = Schema.Struct({
  sourceId: WorkSourceId,
  versionId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export type WorkVersionProgressInput = typeof WorkVersionProgressInput.Type;

/** How many items a version fixes, and how many of them are still open. */
export const WorkVersionProgress = Schema.Struct({
  total: NonNegativeInt,
  open: NonNegativeInt,
});
export type WorkVersionProgress = typeof WorkVersionProgress.Type;

/** One status of a source's workflow: the tracker's id and name, and the Work status it counts as. */
export const WorkWorkflowStatus = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: WorkStatus,
});
export type WorkWorkflowStatus = typeof WorkWorkflowStatus.Type;

/** Every status a source's items can be in, in the order its board shows them. */
export const WorkSourceWorkflow = Schema.Struct({
  statuses: Schema.Array(WorkWorkflowStatus),
  /**
   * The tracker's own priorities, highest first, where the source has a scheme. Absent from older
   * servers and from sources that use Work's own levels.
   */
  priorities: Schema.optionalKey(ForwardCompatibleArray(WorkPriorityOption)),
});
export type WorkSourceWorkflow = typeof WorkSourceWorkflow.Type;

/** What Sentry counts for an issue. The item's `updatedAt` is when it was last seen. */
export const WorkSentryFacts = Schema.Struct({
  culprit: Schema.NullOr(Schema.String),
  level: Schema.String,
  events: NonNegativeInt,
  users: NonNegativeInt,
  firstSeen: Schema.NullOr(IsoDateTime),
});
export type WorkSentryFacts = typeof WorkSentryFacts.Type;

/**
 * A run or delivery of the item ended and its result waits on the person. While it is there the
 * item is held from automatic delivery; acting on the item (a status change, a new start, Dismiss)
 * removes it. An outcome this build does not know reads as stopped, never as finished.
 */
export const WorkHeldResult = Schema.Struct({
  /** `proposal`: a Break down thread's run, whose result is the items it proposed. */
  ended: literalsOr(["thread", "delivery", "proposal"], "thread"),
  outcome: literalsOr(WORK_HELD_OUTCOMES, "stopped"),
  at: IsoDateTime,
  pullRequestNumber: Schema.optionalKey(Schema.Int),
  /** The thread that holds a proposal, so the result can open it; absent for other results. */
  threadId: Schema.optionalKey(ThreadId),
  /** Why Work did not move the item to the status its source names, when it did not. */
  statusMoveSkipped: Schema.optionalKey(Schema.String),
  /** Why the item was not marked done when the merge its owner asked done for landed. */
  markDoneFailed: Schema.optionalKey(Schema.String),
});
export type WorkHeldResult = typeof WorkHeldResult.Type;

export const WORK_FIX_VERSIONS_MAX = 32;

export const WorkItemSummary = Schema.Struct({
  ref: WorkItemRef,
  kind: WorkSourceKind,
  /** Display key: `fd-7k3qa2`, `#123`, `PROJ-12`, `WEB-1A2`, `java:S2068 Login.java`. */
  key: Schema.String,
  title: WorkItemTitle,
  status: WorkStatus,
  nativeStatus: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String })),
  /** The tracker's own issue type, such as a Jira Epic. Absent for sources without types. */
  nativeType: Schema.optionalKey(Schema.Struct({ id: Schema.String, name: Schema.String })),
  blocked: Schema.Boolean,
  priority: ForwardCompatibleNullable(WorkPriority),
  /** The tracker's own priority, such as Jira's Normal; `priority` is the level it reads as. */
  nativePriority: Schema.optionalKey(WorkNativePriority),
  labels: Schema.Array(Schema.String).check(Schema.isMaxLength(32)),
  /** The versions the item is to be fixed in, by name; only where its source has versions. */
  fixVersions: Schema.optionalKey(
    Schema.Array(Schema.String).check(Schema.isMaxLength(WORK_FIX_VERSIONS_MAX)),
  ),
  assignee: Schema.NullOr(WorkPerson),
  parent: Schema.NullOr(WorkItemId),
  blockedBy: Schema.Array(WorkItemId).check(Schema.isMaxLength(50)),
  url: Schema.NullOr(Schema.String),
  /** The source's internal id (GitHub node id, Jira numeric id), when it differs from the key. */
  nativeId: Schema.optionalKey(Schema.String),
  updatedAt: Schema.NullOr(IsoDateTime),
  /** When the item was created, where the source's listing says so. Absent from older servers. */
  createdAt: Schema.optionalKey(IsoDateTime),
  /** Opaque optimistic-concurrency token; writes carrying a stale one are refused. */
  revision: Schema.String,
  /**
   * Present when the item is read-only because its source record cannot be read. `files` names
   * a Markdown item's task file, then the other files sharing its id; absent from older servers.
   */
  invalid: Schema.NullOr(
    Schema.Struct({
      code: Schema.String,
      message: Schema.String,
      files: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMaxLength(8))),
    }),
  ),
  /** Only on a Sentry issue. A shape this build cannot read decodes as absent. */
  sentry: ForwardCompatibleOptional(WorkSentryFacts),
  /** Absent from older servers, and when nothing waits. */
  held: ForwardCompatibleOptional(WorkHeldResult),
  /** A thread or delivery was linked to the item, settled ones too. Absent from older servers. */
  worked: Schema.optionalKey(Schema.Boolean),
  /**
   * A to-do item outside its source's Factory pickup status, so Factory's queue leaves it out.
   * Absent from older servers and wherever the source names no pickup status.
   */
  outsidePickup: Schema.optionalKey(Schema.Boolean),
  /**
   * Assigned to someone other than the account its source signs in as, where the source knows that
   * account. Absent from older servers and from sources with no signed-in person.
   */
  assignedToOther: Schema.optionalKey(Schema.Boolean),
});
export type WorkItemSummary = typeof WorkItemSummary.Type;

export const WorkOpenItemsInput = Schema.Struct({ sourceId: WorkSourceId });
export type WorkOpenItemsInput = typeof WorkOpenItemsInput.Type;

/** What a count of whose move an open item is needs of it; the rest stays on the server. */
export const WorkOpenItem = Schema.Struct({
  ref: WorkItemRef,
  status: WorkStatus,
  labels: WorkItemSummary.fields.labels,
  held: WorkItemSummary.fields.held,
  worked: WorkItemSummary.fields.worked,
  assignedToOther: WorkItemSummary.fields.assignedToOther,
});
export type WorkOpenItem = typeof WorkOpenItem.Type;

/** A source's open items, as far as the list reads them by itself; `more` when it stopped short. */
export const WorkOpenItems = Schema.Struct({
  items: ForwardCompatibleArray(WorkOpenItem),
  more: Schema.Boolean,
});
export type WorkOpenItems = typeof WorkOpenItems.Type;

/**
 * The line a pull request for the item carries in its description, where the item's source reads
 * one: Sentry links the fix to the issue a `Fixes <short ID>` line names. Null for other sources.
 */
export const workItemClosingLine = (item: {
  readonly kind: WorkSourceKind;
  readonly key: string;
}): string | null => (item.kind === "sentry" ? `Fixes ${item.key}` : null);

export const WorkComment = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(WorkPerson),
  body: Schema.String.check(Schema.isMaxLength(16_000)),
  createdAt: IsoDateTime,
  updatedAt: Schema.NullOr(IsoDateTime),
  /** The source's signed-in account wrote it. Absent from older servers and other sources. */
  mine: Schema.optionalKey(Schema.Boolean),
  /** It was edited after it was posted. */
  edited: Schema.optionalKey(Schema.Boolean),
  /** Work posted it: a thread's result, a Factory update or an agent's comment. It stays as posted. */
  postedByWork: Schema.optionalKey(Schema.Boolean),
  /** `body` is not all of it, cut or lost on the way to Markdown, so it is edited in the source. */
  partial: Schema.optionalKey(Schema.Boolean),
  /** The people `body` mentions, for an edit to keep them mentioned. */
  mentions: Schema.optionalKey(WorkMentions),
});
export type WorkComment = typeof WorkComment.Type;

/** One work log of an item: who logged how long, from when, with what note. */
export const WorkTimeLog = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(WorkPerson),
  /** As the tracker writes it, such as `1h 30m`. */
  timeSpent: Schema.String,
  seconds: NonNegativeInt,
  startedAt: IsoDateTime,
  note: Schema.String.check(Schema.isMaxLength(16_000)),
  /** The source's signed-in account wrote it, so it may edit or delete it. */
  mine: Schema.Boolean,
});
export type WorkTimeLog = typeof WorkTimeLog.Type;

const WorkTimeTotalsFields = {
  originalEstimate: Schema.NullOr(Schema.String),
  originalEstimateSeconds: Schema.NullOr(NonNegativeInt),
  timeSpent: Schema.NullOr(Schema.String),
  timeSpentSeconds: Schema.NullOr(NonNegativeInt),
  remaining: Schema.NullOr(Schema.String),
  remainingSeconds: Schema.NullOr(NonNegativeInt),
};

/** An item's three time totals; each is null while it has none. */
export const WorkTimeTotals = Schema.Struct(WorkTimeTotalsFields);
export type WorkTimeTotals = typeof WorkTimeTotals.Type;

/** One person's share of an item's logged time. */
export const WorkTimePersonTotal = Schema.Struct({
  person: Schema.NullOr(WorkPerson),
  seconds: NonNegativeInt,
  logs: NonNegativeInt,
  /** The source's signed-in account logged it. */
  mine: Schema.Boolean,
});
export type WorkTimePersonTotal = typeof WorkTimePersonTotal.Type;

/** An item's time where its source tracks time; each total is null while it has none. */
export const WorkTimeTracking = Schema.Struct({
  ...WorkTimeTotalsFields,
  /** The latest, newest first, at most `WORK_TIME_LOGS_MAX`. */
  logs: ForwardCompatibleArray(WorkTimeLog),
  logsTruncated: Schema.Boolean,
  /** Time per person over all of the item's logs, most first. Absent from older servers. */
  people: Schema.optionalKey(ForwardCompatibleArray(WorkTimePersonTotal)),
  /** Set when `people` counts only this many latest logs, the tracker holding more than are read. */
  peopleLatest: Schema.optionalKey(NonNegativeInt),
});
export type WorkTimeTracking = typeof WorkTimeTracking.Type;
export const WORK_TIME_LOGS_MAX = 20;

export const WorkTransition = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  to: WorkStatus,
  toName: Schema.String,
  /** Needs fields beyond a resolution; listed but refused in this build. */
  requiresFields: Schema.Boolean,
  /** The only field it needs is a comment, which a status write can carry. */
  needsComment: Schema.optionalKey(Schema.Boolean),
});
export type WorkTransition = typeof WorkTransition.Type;

/** `breakdown` proposes child items and is offered only where the `threads.breakdown` feature is. */
export const WorkThreadMode = Schema.Literals(["scope", "plan", "implement", "breakdown"]);
export type WorkThreadMode = typeof WorkThreadMode.Type;

export const WorkThreadLinkSource = Schema.Literals(["started", "manual", "agent"]);
export type WorkThreadLinkSource = typeof WorkThreadLinkSource.Type;

/** The feature that made a link on Work's behalf; absent for links Work made itself. */
export const WorkThreadLinkOrigin = Schema.Literal("factory");
export type WorkThreadLinkOrigin = typeof WorkThreadLinkOrigin.Type;

const WorkLinkCommentMarker = {
  /** Written before the comment is posted, so a crash between the two is found again. */
  claimedAt: IsoDateTime,
  /** Written once the comment is known to be on the item; absent while only claimed. */
  postedAt: Schema.optionalKey(IsoDateTime),
};

/**
 * The server's record that it posted a plain thread's result on the item, once per link. Kept
 * inside the link's `run`, so it needs no column and a link stored before it reads as not posted.
 */
export const WorkThreadLinkResult = Schema.Struct({
  ...WorkLinkCommentMarker,
  /** The pull request the result comment named; absent when the thread had none then. */
  pullRequestNumber: Schema.optionalKey(Schema.Int),
  /** The one later comment, for a pull request that appeared after the result was posted. */
  pullRequestComment: Schema.optionalKey(
    Schema.Struct({ ...WorkLinkCommentMarker, pullRequestNumber: Schema.Int }),
  ),
});
export type WorkThreadLinkResult = typeof WorkThreadLinkResult.Type;

/** A thread attached to an item. The snapshot is what the thread was started from. */
export const WorkThreadLink = Schema.Struct({
  ref: WorkItemRef,
  threadId: ThreadId,
  source: WorkThreadLinkSource,
  /** An origin from a newer server decodes as absent. */
  origin: ForwardCompatibleOptional(WorkThreadLinkOrigin),
  linkedAt: IsoDateTime,
  /**
   * When its thread settled, ending the link: only an item's detail lists such a link, and only
   * while the thread is neither archived nor deleted.
   */
  settledAt: Schema.optionalKey(IsoDateTime),
  snapshot: Schema.Struct({
    key: Schema.String,
    title: Schema.String,
    status: WorkStatus,
    url: Schema.NullOr(Schema.String),
    revision: Schema.String,
    mode: ForwardCompatibleOptional(WorkThreadMode),
    /** Work moved the item to `in_progress` on start, so a failed run may offer to undo it. */
    autoStarted: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
    /**
     * What the item said when the thread was linked, as its detail's `scopeFingerprint` reads it.
     * Written once with the link. Links stored before it have none.
     */
    scopeFingerprint: Schema.optionalKey(Schema.String),
  }),
  /** The last terminal run outcome the server saw: the item-side trace of a stop or failure. */
  run: Schema.NullOr(
    Schema.Struct({
      status: Schema.String,
      at: IsoDateTime,
      /** A record from a newer server that this build cannot read decodes as absent. */
      result: ForwardCompatibleOptional(WorkThreadLinkResult),
    }),
  ),
});
export type WorkThreadLink = typeof WorkThreadLink.Type;

/**
 * Whether what the item asks for changed since the thread was linked to it. Only a title or body
 * edit moves a fingerprint: a comment, Notes, a status or an assignee moves the revision alone, and
 * the revision stays what a write is guarded by. Without both fingerprints there is nothing to
 * compare, so a link stored before they existed never claims a change.
 */
export const workItemScopeChanged = (
  link: { readonly snapshot: { readonly scopeFingerprint?: string | undefined } },
  item: { readonly scopeFingerprint?: string | undefined },
): boolean =>
  link.snapshot.scopeFingerprint !== undefined &&
  item.scopeFingerprint !== undefined &&
  link.snapshot.scopeFingerprint !== item.scopeFingerprint;

/**
 * Whether the requirements changed since the thread was started from the item, as every surface
 * and agent reads it: a settled thread will never act on an edit, so its link never claims one.
 */
export const changedSinceLink = (
  link: {
    readonly settledAt?: string | undefined;
    readonly snapshot: { readonly scopeFingerprint?: string | undefined };
  },
  item: { readonly scopeFingerprint?: string | undefined },
): boolean => link.settledAt === undefined && workItemScopeChanged(link, item);

export const WorkItemChild = Schema.Struct({
  itemId: WorkItemId,
  key: Schema.String,
  title: Schema.String,
  status: WorkStatus,
});
export type WorkItemChild = typeof WorkItemChild.Type;

/**
 * What an item's parent is, as the item's own read names it. `inSource` when the item's source
 * holds the parent; a Jira parent in another project of the site is not, and opens by its URL.
 */
export const WorkItemParent = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  status: WorkStatus,
  statusName: Schema.optionalKey(Schema.String),
  typeName: Schema.optionalKey(Schema.String),
  url: Schema.NullOr(Schema.String),
  inSource: Schema.Boolean,
});
export type WorkItemParent = typeof WorkItemParent.Type;

/**
 * An item the detail's blockedBy or blocking names, with its status as the read saw it.
 * Sources list the ones they can read; a key without an entry shows without a status.
 */
export const WorkItemRelated = Schema.Struct({
  itemId: WorkItemId,
  key: Schema.String,
  status: WorkStatus,
  statusName: Schema.optionalKey(Schema.String),
});
export type WorkItemRelated = typeof WorkItemRelated.Type;

export const WorkItemDetail = Schema.Struct({
  ...WorkItemSummary.fields,
  body: Schema.String.check(Schema.isMaxLength(65_536)),
  bodyTruncated: Schema.Boolean,
  /** `lossy` when the source's rich text lost content on the way to Markdown. */
  bodyFidelity: Schema.Literals(["exact", "lossy"]),
  /** Bounded by the adapter (`COMMENTS_MAX`); `commentsTruncated` says when it cut. */
  comments: ForwardCompatibleArray(WorkComment),
  commentsTruncated: Schema.Boolean,
  /** Where the page before the oldest comment shown starts; absent when none can be loaded. */
  commentsCursor: Schema.optionalKey(Schema.String),
  children: ForwardCompatibleArray(WorkItemChild),
  /** Absent from older servers and from sources that cannot name the parent's title. */
  parentSummary: ForwardCompatibleOptional(WorkItemParent),
  blocking: Schema.Array(WorkItemId),
  /** Absent from older servers. */
  related: Schema.optionalKey(ForwardCompatibleArray(WorkItemRelated)),
  links: ForwardCompatibleArray(WorkThreadLink),
  transitions: ForwardCompatibleArray(WorkTransition),
  capabilities: WorkSourceCapabilities,
  /** Present only where the item's source tracks time. */
  time: ForwardCompatibleOptional(WorkTimeTracking),
  /** The Markdown file's project-relative path. */
  locator: Schema.optionalKey(Schema.String),
  /**
   * A hash of all the item says without its comments, however much of it `body` holds. Absent from
   * older servers, and while its source cannot read it cleanly (`invalid`).
   */
  scopeFingerprint: Schema.optionalKey(Schema.String),
});
export type WorkItemDetail = typeof WorkItemDetail.Type;

export const WorkItemGetInput = Schema.Struct({ ref: WorkItemRef });
export type WorkItemGetInput = typeof WorkItemGetInput.Type;

export const WorkListQuery = Schema.Struct({
  sourceId: WorkSourceId,
  search: Schema.optionalKey(WorkSearchText),
  statuses: Schema.optionalKey(Schema.Array(WorkListStatus)),
  assignee: Schema.optionalKey(Schema.Literals(["me"])),
  /** One person's items by the id the source names them by, or null for unassigned items. */
  assignedTo: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(200)))),
  /** The tracker's own issue type names, such as `Bug`; an item of any of them is listed. */
  types: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(200))).check(Schema.isMaxLength(20)),
  ),
  /** The tracker's own status names, such as `In Review`; an item in any of them is listed. */
  statusNames: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(200))).check(Schema.isMaxLength(50)),
  ),
  /** Fix version names; an item fixed in any of them is listed. */
  fixVersions: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(255))).check(Schema.isMaxLength(20)),
  ),
  labels: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Only the items whose parent is this item; a source that cannot filter refuses the query. */
  parent: Schema.optionalKey(WorkItemId),
  /** Opaque continuation from the previous page. */
  cursor: Schema.optionalKey(Schema.String.check(Schema.isBetweenLength(1, 2048))),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(50)),
  ),
});
export type WorkListQuery = typeof WorkListQuery.Type;

/** The filters a list asks for, which its source must name among its capabilities' `filters`. */
export const workListQueryFilters = (
  query: Pick<WorkListQuery, "assignedTo" | "types" | "statusNames" | "fixVersions">,
): ReadonlyArray<WorkListFilter> => [
  ...(query.assignedTo === undefined ? [] : (["assignee"] as const)),
  ...(query.types === undefined || query.types.length === 0 ? [] : (["type"] as const)),
  ...(query.statusNames === undefined || query.statusNames.length === 0
    ? []
    : (["status"] as const)),
  ...(query.fixVersions === undefined || query.fixVersions.length === 0
    ? []
    : (["version"] as const)),
];

export const WorkListResult = Schema.Struct({
  items: ForwardCompatibleArray(WorkItemSummary),
  nextCursor: Schema.NullOr(Schema.String),
  /** The source could not be read completely (for example past its file cap). */
  stale: Schema.Boolean,
  /** Every item the query matches, across all pages, where the source counts them cheaply. */
  total: Schema.optionalKey(NonNegativeInt),
});
export type WorkListResult = typeof WorkListResult.Type;

export const WorkPeopleQuery = Schema.Struct({
  sourceId: WorkSourceId,
  query: Schema.String.check(Schema.isMaxLength(200)),
  /** Narrows to people assignable on this item, where the source distinguishes. */
  itemId: Schema.optionalKey(WorkItemId),
});
export type WorkPeopleQuery = typeof WorkPeopleQuery.Type;

/**
 * A person a search offers, with what tells namesakes apart where the source gives it: `detail` is
 * an email or account name, `avatarUrl` their picture.
 */
export const WorkPersonOption = Schema.Struct({
  ...WorkPerson.fields,
  detail: Schema.optionalKey(Schema.String),
  avatarUrl: Schema.optionalKey(Schema.String),
});
export type WorkPersonOption = typeof WorkPersonOption.Type;

export const WorkPeopleResult = Schema.Struct({ people: Schema.Array(WorkPersonOption) });
export type WorkPeopleResult = typeof WorkPeopleResult.Type;

/** Stable key a client resends on retry of a non-idempotent write (create, comment). */
const WorkClientRequestId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));

export const WorkItemCreateInput = Schema.Struct({
  sourceId: WorkSourceId,
  title: WorkItemTitle,
  body: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(65_536))),
  priority: Schema.optionalKey(WorkPriority),
  /** A priority of the source's scheme by its id; refused where the source has none. */
  nativePriority: Schema.optionalKey(Schema.String.check(Schema.isBetweenLength(1, 255))),
  labels: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMaxLength(32))),
  /** A person by the id the source names them by, or null to leave the item unassigned. */
  assignee: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Assigns the account the source signs in as; refused beside `assignee`. */
  assignToMe: Schema.optionalKey(Schema.Literal(true)),
  parent: Schema.optionalKey(WorkItemId),
  /** The tracker's issue type by name; a source without types refuses it. */
  type: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(255))),
  /** A Jira duration such as `1d 4h`, the original estimate; a source without estimates refuses it. */
  estimate: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  /** Written with the item where the source can; other sources ignore it. */
  blockedBy: Schema.optionalKey(Schema.Array(WorkItemId).check(Schema.isMaxLength(50))),
  clientRequestId: Schema.optionalKey(WorkClientRequestId),
});
export type WorkItemCreateInput = typeof WorkItemCreateInput.Type;

/** Labels change by add and remove so a concurrent remote edit is not overwritten. */
export const WorkLabelsPatch = Schema.Struct({
  add: Schema.Array(Schema.String),
  remove: Schema.Array(Schema.String),
});
export type WorkLabelsPatch = typeof WorkLabelsPatch.Type;

export const WorkItemPatch = Schema.Struct({
  ref: WorkItemRef,
  /** Required by the service for title and body writes; optional for field writes. */
  expectedRevision: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(WorkItemTitle),
  body: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(65_536))),
  priority: Schema.optionalKey(Schema.NullOr(WorkPriority)),
  /** A priority of the source's scheme by its id, or null for none; refused beside `priority`. */
  nativePriority: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(Schema.isBetweenLength(1, 255))),
  ),
  labels: Schema.optionalKey(WorkLabelsPatch),
  assignee: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Assigns the account the source signs in as; refused beside `assignee`. */
  assignToMe: Schema.optionalKey(Schema.Literal(true)),
  parent: Schema.optionalKey(Schema.NullOr(WorkItemId)),
  blockedBy: Schema.optionalKey(Schema.Array(WorkItemId).check(Schema.isMaxLength(50))),
  /** By name, like labels; a name the source's project does not have is refused. */
  fixVersions: Schema.optionalKey(WorkLabelsPatch),
});
export type WorkItemPatch = typeof WorkItemPatch.Type;

export const WorkSetStatusInput = Schema.Struct({
  ref: WorkItemRef,
  status: Schema.optionalKey(WorkNativeStatus),
  /** A source-native transition, used when `status` alone is ambiguous. */
  transitionId: Schema.optionalKey(Schema.String),
  expectedRevision: Schema.optionalKey(Schema.String),
  /** Why, where the source asks: SonarQube records it on the issues it accepts. */
  reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
  /** A comment the transition carries, for a workflow that asks for one; Jira only. */
  comment: Schema.optionalKey(Schema.String.check(Schema.isBetweenLength(1, 16_000))),
  /** Names the waiting result this change releases, so its Undo can name it back. */
  releaseId: Schema.optionalKey(WorkClientRequestId),
  /** This change is an Undo: it holds the item again on the result that release let go. */
  restoreRelease: Schema.optionalKey(WorkClientRequestId),
}).check(
  Schema.makeFilter((input) =>
    (input.status === undefined) !== (input.transitionId === undefined)
      ? true
      : "Give exactly one of status or transitionId.",
  ),
);
export type WorkSetStatusInput = typeof WorkSetStatusInput.Type;

/** Releases the result that waits on the person, so the item is eligible for delivery again. */
export const WorkDismissResultInput = Schema.Struct({
  ref: WorkItemRef,
  releaseId: Schema.optionalKey(WorkClientRequestId),
});
export type WorkDismissResultInput = typeof WorkDismissResultInput.Type;
/** Undo of a Dismiss: holds the item again on the result that release let go. */
export const WorkRestoreResultInput = Schema.Struct({
  ref: WorkItemRef,
  releaseId: WorkClientRequestId,
});
export type WorkRestoreResultInput = typeof WorkRestoreResultInput.Type;

export const WorkCommentInput = Schema.Struct({
  ref: WorkItemRef,
  body: Schema.String.check(Schema.isBetweenLength(1, 16_000)),
  clientRequestId: Schema.optionalKey(WorkClientRequestId),
  mentions: Schema.optionalKey(WorkMentions),
});
export type WorkCommentInput = typeof WorkCommentInput.Type;

export const WorkCommentResult = Schema.Struct({ commentId: Schema.NullOr(Schema.String) });
export type WorkCommentResult = typeof WorkCommentResult.Type;

const WorkCommentId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const WorkCommentsCursor = TrimmedNonEmptyString.check(Schema.isMaxLength(1024));

/** The page of comments before `cursor`, an item's `commentsCursor` or a page's. */
export const WorkCommentsPageInput = Schema.Struct({
  ref: WorkItemRef,
  cursor: WorkCommentsCursor,
});
export type WorkCommentsPageInput = typeof WorkCommentsPageInput.Type;

/** Oldest first; `cursor` is absent once no older comment is left. */
export const WorkCommentsPage = Schema.Struct({
  comments: ForwardCompatibleArray(WorkComment),
  cursor: Schema.optionalKey(Schema.String),
});
export type WorkCommentsPage = typeof WorkCommentsPage.Type;

export const WorkCommentEditInput = Schema.Struct({
  ref: WorkItemRef,
  commentId: WorkCommentId,
  body: Schema.String.check(Schema.isBetweenLength(1, 16_000)),
  mentions: Schema.optionalKey(WorkMentions),
});
export type WorkCommentEditInput = typeof WorkCommentEditInput.Type;

export const WorkCommentDeleteInput = Schema.Struct({ ref: WorkItemRef, commentId: WorkCommentId });
export type WorkCommentDeleteInput = typeof WorkCommentDeleteInput.Type;

/** A duration in the form `isWorkEstimate` takes; the service refuses another in its words. */
const WorkDuration = Schema.String.check(Schema.isMaxLength(64));

export const WorkLogTimeInput = Schema.Struct({
  ref: WorkItemRef,
  duration: WorkDuration,
  startedAt: IsoDateTime,
  note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_000))),
  clientRequestId: Schema.optionalKey(WorkClientRequestId),
});
export type WorkLogTimeInput = typeof WorkLogTimeInput.Type;

export const WorkLogTimeResult = Schema.Struct({ logId: Schema.String });
export type WorkLogTimeResult = typeof WorkLogTimeResult.Type;

export const WorkDeleteTimeLogInput = Schema.Struct({
  ref: WorkItemRef,
  logId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /**
   * Set by an undo: the remaining estimate from before the log, null for none. Absent, the log's
   * time goes back to the remaining estimate.
   */
  restoreRemaining: Schema.optionalKey(Schema.NullOr(WorkDuration)),
});
export type WorkDeleteTimeLogInput = typeof WorkDeleteTimeLogInput.Type;

/** Replaces one log's time, start and note; an undo sends the log's previous values. */
export const WorkUpdateTimeLogInput = Schema.Struct({
  ref: WorkItemRef,
  logId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  duration: WorkDuration,
  startedAt: IsoDateTime,
  note: Schema.String.check(Schema.isMaxLength(16_000)),
});
export type WorkUpdateTimeLogInput = typeof WorkUpdateTimeLogInput.Type;

/** A null estimate clears it. A given `remaining` sets the remaining estimate too, null clears it. */
export const WorkSetEstimateInput = Schema.Struct({
  ref: WorkItemRef,
  estimate: Schema.NullOr(WorkDuration),
  remaining: Schema.optionalKey(Schema.NullOr(WorkDuration)),
});
export type WorkSetEstimateInput = typeof WorkSetEstimateInput.Type;

/** At most one selector; none means every open link in the environment, bounded. */
export const WorkLinksQuery = Schema.Struct({
  threadId: Schema.optionalKey(ThreadId),
  ref: Schema.optionalKey(WorkItemRef),
  projectId: Schema.optionalKey(ProjectId),
}).check(
  Schema.makeFilter((query) =>
    [query.threadId, query.ref, query.projectId].filter((value) => value !== undefined).length <= 1
      ? true
      : "Give at most one of threadId, ref or projectId.",
  ),
);
export type WorkLinksQuery = typeof WorkLinksQuery.Type;

export const WorkLinksResult = Schema.Struct({
  links: ForwardCompatibleArray(WorkThreadLink),
  truncated: Schema.Boolean,
});
export type WorkLinksResult = typeof WorkLinksResult.Type;

export const WorkLinkSetInput = Schema.Struct({
  ref: WorkItemRef,
  threadId: ThreadId,
  action: Schema.Literals(["link", "unlink"]),
});
export type WorkLinkSetInput = typeof WorkLinkSetInput.Type;

export const WorkLinkSetResult = Schema.Struct({ linked: Schema.Boolean });
export type WorkLinkSetResult = typeof WorkLinkSetResult.Type;

/** The selectors are hints kept for forward compatibility; the server refreshes every source. */
export const WorkRefreshInput = Schema.Struct({
  sourceId: Schema.optionalKey(WorkSourceId),
  projectId: Schema.optionalKey(ProjectId),
});
export type WorkRefreshInput = typeof WorkRefreshInput.Type;

/** Who started the thread; the MCP path sets `mcp` server-side. */
export const WorkCreationSource = Schema.Literals(["web", "mobile"]);
export type WorkCreationSource = typeof WorkCreationSource.Type;

/** Mapped to the orchestration launch strategy server-side; `baseRef` is always `HEAD`. */
export const WorkWorkspaceStrategy = Schema.Union([
  Schema.Struct({ type: Schema.Literal("root") }),
  Schema.Struct({
    type: Schema.Literal("worktree"),
    branch: Schema.optionalKey(TrimmedNonEmptyString),
  }),
]);
export type WorkWorkspaceStrategy = typeof WorkWorkspaceStrategy.Type;

export const WorkStartThreadInput = Schema.Struct({
  ref: WorkItemRef,
  /** Client-minted so a lost response retried with the same id replays the same launch. */
  threadId: Schema.optionalKey(ThreadId),
  creationSource: WorkCreationSource,
  mode: WorkThreadMode.pipe(Schema.withDecodingDefault(Effect.succeed("implement" as const))),
  workspaceStrategy: Schema.optionalKey(WorkWorkspaceStrategy),
  modelSelection: Schema.optionalKey(ModelSelection),
  runtimeMode: Schema.optionalKey(RuntimeMode),
  /** Appended to the generated prompt. */
  prompt: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8_000))),
  /** Start another thread even though an open one is already linked. */
  force: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type WorkStartThreadInput = typeof WorkStartThreadInput.Type;

export const WorkStartThreadResult = Schema.Struct({
  threadId: ThreadId,
  /** An open linked thread was returned instead of a new launch. */
  resumed: Schema.Boolean,
});
export type WorkStartThreadResult = typeof WorkStartThreadResult.Type;

const WORK_ERROR_REASONS = [
  "invalid_request",
  "not_found",
  "forbidden",
  "unsupported",
  "stale",
  "conflict",
  "unavailable",
  "unauthenticated",
  "rate_limited",
  "model_missing",
] as const;
export type WorkErrorReasonValue = (typeof WORK_ERROR_REASONS)[number];
const isWorkErrorReason = Schema.is(Schema.Literals(WORK_ERROR_REASONS));

/**
 * `stale`: the expected revision no longer matches; `current` carries the item as it is now.
 * `conflict`: the request is ambiguous or collides; `candidates` lists transitions to pick from.
 * `model_missing`: a thread start names no model and the project has no default one.
 * `unavailable`: the source is unreachable, or a newer server's reason this build does not know.
 */
export const WorkErrorReason = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Literals(WORK_ERROR_REASONS),
    SchemaTransformation.transform<WorkErrorReasonValue, string>({
      decode: (value) => (isWorkErrorReason(value) ? value : "unavailable"),
      encode: (value) => value,
    }),
  ),
);
export type WorkErrorReason = typeof WorkErrorReason.Type;

export class WorkError extends Schema.TaggedError<WorkError>()("WorkError", {
  reason: WorkErrorReason,
  message: Schema.String,
  retryAt: Schema.optionalKey(IsoDateTime),
  current: Schema.optionalKey(WorkItemSummary),
  candidates: Schema.optionalKey(Schema.Array(WorkTransition)),
}) {}
