import * as Schema from "effect/Schema";

import { ForwardCompatibleArray } from "../../baseSchemas.ts";
import { WorkSourceKind } from "./schemas.ts";

// A major version change is incompatible; additive behavior arrives as a new feature.
const WORK_MANAGEMENT_VERSION = 1;

export const WorkManagementFeature = Schema.Literals([
  "sources",
  "items.write",
  "comments",
  "links",
  "threads.start",
  "people",
  // A list's status filter takes `unknown`; an older server refuses a list that names it.
  "items.unknown-status",
  // Agents propose items for a thread and the owner creates the ones they choose.
  "proposals",
  // Start offers the Break down thread mode.
  "threads.breakdown",
  // A Jira source names the statuses its items move to; an older server drops the names.
  "jira.status-moves",
  // `work.sources.workflow` answers a source's statuses in board order.
  "sources.workflow",
  // `work.items.open` answers a source's open items for the projects page's counts.
  "items.open",
  // A Jira item that tracks time carries it, and its time is logged and estimated here.
  "items.time",
  // A list narrows by a person, unassigned, issue types and native statuses, as each source's
  // capabilities' `filters` name; an older server ignores those keys.
  "items.filters",
  // A source's version is released, unreleased and edited here (`work.sources.updateVersion`),
  // and its progress read (`work.sources.versionProgress`).
  "versions.release",
  // `work.sources.types` answers the issue types a Jira source's items are created as.
  "sources.types",
  // A Jira or Markdown source keeps `boardColumns`; an older server drops the choice.
  "sources.board-columns",
  // A Jira or Markdown source keeps `pickupStatus`, which Factory's queue follows.
  "sources.pickup-status",
]);
export type WorkManagementFeature = typeof WorkManagementFeature.Type;

/** Source kinds and features from a newer server are dropped instead of failing to decode. */
export const WorkManagementCapability = Schema.Struct({
  version: Schema.Int,
  sourceKinds: ForwardCompatibleArray(WorkSourceKind),
  features: ForwardCompatibleArray(WorkManagementFeature),
  /** The kinds whose adapter can close an item on merge. Absent from older servers. */
  closeOnMergeKinds: Schema.optionalKey(ForwardCompatibleArray(WorkSourceKind)),
});
export type WorkManagementCapability = typeof WorkManagementCapability.Type;

export interface WorkManagementSupport {
  readonly sourceKinds: ReadonlySet<WorkSourceKind>;
  readonly features: ReadonlySet<WorkManagementFeature>;
  /** Empty for a server that does not know the setting, so no surface offers it there. */
  readonly closeOnMergeKinds: ReadonlySet<WorkSourceKind>;
}

/**
 * The Work an environment advertises, or undefined when it advertises none or another major
 * version. Only listed features are supported; nothing is implied by the version alone.
 */
export function workManagementSupport(capabilities: {
  readonly workManagement?: WorkManagementCapability | undefined;
}): WorkManagementSupport | undefined {
  const work = capabilities.workManagement;
  if (work?.version !== WORK_MANAGEMENT_VERSION) return undefined;
  return {
    sourceKinds: new Set(work.sourceKinds),
    features: new Set(work.features),
    closeOnMergeKinds: new Set(work.closeOnMergeKinds),
  };
}

/**
 * What a server advertises: `sourceKinds` lists only the adapters it registered and `features`
 * only what its handlers serve, so a client never shows a control the server refuses.
 */
export const workManagementCapability = (input: {
  readonly sourceKinds: ReadonlyArray<WorkSourceKind>;
  readonly features: ReadonlyArray<WorkManagementFeature>;
  readonly closeOnMergeKinds?: ReadonlyArray<WorkSourceKind>;
}): WorkManagementCapability => ({
  version: WORK_MANAGEMENT_VERSION,
  sourceKinds: input.sourceKinds,
  features: input.features,
  ...(input.closeOnMergeKinds === undefined ? {} : { closeOnMergeKinds: input.closeOnMergeKinds }),
});

/**
 * The capability this release's server advertises. It lives here, not in the server feature,
 * so the environment descriptor imports a constant rather than the whole Work runtime; the
 * server's feature test asserts its registered adapters match these kinds.
 */
export const WORK_MANAGEMENT_CAPABILITY: WorkManagementCapability = workManagementCapability({
  sourceKinds: ["markdown", "github", "jira", "sentry", "code-quality"],
  features: [
    "sources",
    "items.write",
    "comments",
    "links",
    "threads.start",
    "people",
    "items.unknown-status",
    "proposals",
    "threads.breakdown",
    "jira.status-moves",
    "sources.workflow",
    "items.open",
    "items.time",
    "items.filters",
    "versions.release",
    "sources.types",
    "sources.board-columns",
    "sources.pickup-status",
  ],
  closeOnMergeKinds: ["markdown", "github", "jira", "sentry"],
});
