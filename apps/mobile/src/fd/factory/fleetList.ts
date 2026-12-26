import { mSource as m } from "gt-react-native";
import {
  FACTORY_FACT_NOT_READ,
  factoryFleet,
  type FactoryFleetEnvironment,
  factoryFleetGroups,
  type FactoryFleetRow,
  factoryFleetRowElapsed,
  factoryFleetRowLine,
  factoryFleetRowStage,
  factoryRepositoriesLine,
  type FactoryStageStep,
  factorySummaryParts,
  type FactorySummaryPart,
  factoryTitleRestatesStatus,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

import type { MessageResolver } from "../../i18n/messages";

/** The Work item screen's params for a row's item, so Work needs nothing from Factory. */
export interface MobileFleetTarget {
  readonly name: "WorkItem";
  readonly params: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly sourceId: string;
    readonly itemId: string;
  };
}

/** One row of the mobile Factory list. */
export interface MobileFleetRow {
  readonly key: string;
  /** The project's title, with its environment's label while more than one serves Factory. */
  readonly project: string;
  /** The Work item the delivery is for: its title, or its id when its source could not be read. */
  readonly item: string;
  /** What it comes to now; undefined where it would only repeat the status. */
  readonly nextAction: string | undefined;
  readonly status: string;
  /** The current stage by its strip's name. */
  readonly stage: string | undefined;
  /** Its pipeline's stages, drawn as marks beside the current one's name. */
  readonly stages: ReadonlyArray<FactoryStageStep>;
  /** How long its stage has run or, blocked, "blocked 3h". */
  readonly elapsed: string;
  /** The line the web row says too, in the same order; see `factoryFleetRowLine`. */
  readonly line: string | undefined;
  /** Whether `line` is the repositories' summary, which keeps to one line at every text size. */
  readonly lineIsSummary: boolean;
  /**
   * A delivery across several repositories' pull requests in one line, as the item's section
   * lists them; see `factoryRepositoriesLine`. Undefined for one repository.
   */
  readonly repositories: string | undefined;
  /** Whether that line waits on its owner, not on a slot. */
  readonly forYou: boolean;
  /** A blocked delivery's step for its reason, under that reason; for Answer, the reply line. */
  readonly nextStep: string | undefined;
  /** The item's Work status, queue priority and assignee on one line. */
  readonly facts: string;
  readonly target: MobileFleetTarget;
  /** The shared row it names, whose action, controls and links its buttons and menu offer. */
  readonly fleet: FactoryFleetRow;
}

/** What the list names projects and environments by; an id stands in for a missing name. */
export interface MobileFleetLabels {
  readonly projects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: ProjectId;
    readonly title: string;
  }>;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly environmentLabel: string;
  }>;
}

/** Where a fleet row leads: its item's Work item screen, whose Factory section shows the rest. */
export const mobileFleetRowTarget = (
  row: Pick<FactoryFleetRow, "environmentId" | "projectId" | "itemRef">,
): MobileFleetTarget => ({
  name: "WorkItem",
  params: {
    environmentId: row.environmentId,
    projectId: row.projectId,
    sourceId: row.itemRef.sourceId,
    itemId: row.itemRef.itemId,
  },
});

/**
 * A row's item facts on one line: Work status, queue priority when set, and assignee, where the
 * item's source was read. The delivery's own status and stage already head the row.
 */
export const mobileFleetFacts = (facts: FactoryFleetRow["facts"]): string =>
  [
    ...new Set(
      facts
        .filter((fact) => fact.key !== "delivery" && fact.value !== FACTORY_FACT_NOT_READ)
        .map((fact) => fact.value),
    ),
  ].join(" · ");

/**
 * The mobile list's rows: the shared fleet, in its order (needing you first, no done or
 * cancelled deliveries), each named for display and carrying where it leads.
 */
export function mobileFleetRows(
  environments: ReadonlyArray<FactoryFleetEnvironment>,
  labels: MobileFleetLabels,
  resolve: MessageResolver = m,
  nowMs: number = Date.now(),
): ReadonlyArray<MobileFleetRow> {
  return factoryFleet(environments, resolve).map(
    mobileFleetRowNamer(environments, labels, nowMs, resolve),
  );
}

/** One entry of the mobile list: a section's heading with its count, or a delivery's row. */
export type MobileFleetListItem =
  | {
      readonly type: "heading";
      readonly key: string;
      readonly section: "needsYou" | "running";
      readonly count: number;
    }
  | { readonly type: "row"; readonly key: string; readonly row: MobileFleetRow };

/**
 * The mobile list as the Factory view heads it: "Needs you", then "Running", each heading before
 * its rows in the shared order and a section with no rows left out; and the summary line of what
 * the list shows, with no Up next or merged counts, which this screen does not read.
 */
export function mobileFleetList(
  environments: ReadonlyArray<FactoryFleetEnvironment>,
  labels: MobileFleetLabels,
  resolve: MessageResolver = m,
  nowMs: number = Date.now(),
): {
  readonly items: ReadonlyArray<MobileFleetListItem>;
  readonly summary: ReadonlyArray<FactorySummaryPart>;
} {
  const fleet = factoryFleet(environments, resolve);
  const groups = factoryFleetGroups(fleet);
  const name = mobileFleetRowNamer(environments, labels, nowMs, resolve);
  const items: Array<MobileFleetListItem> = [];
  for (const section of ["needsYou", "running"] as const) {
    const rows = groups[section];
    if (rows.length === 0) continue;
    items.push({ type: "heading", key: `heading:${section}`, section, count: rows.length });
    for (const row of rows) items.push({ type: "row", key: row.key, row: name(row) });
  }
  return {
    items,
    summary: factorySummaryParts({ rows: fleet, upNext: [], merged: 0 }, resolve),
  };
}

const mobileFleetRowNamer = (
  environments: ReadonlyArray<FactoryFleetEnvironment>,
  labels: MobileFleetLabels,
  nowMs: number,
  resolve: MessageResolver,
) => {
  const titles = new Map(
    labels.projects.map((project) => [
      JSON.stringify([project.environmentId, project.id]),
      project.title,
    ]),
  );
  const environmentLabels = new Map(
    labels.environments.map((entry) => [entry.environmentId, entry.environmentLabel]),
  );
  const multipleEnvironments = environments.filter((entry) => entry.supported).length > 1;
  return (row: FactoryFleetRow): MobileFleetRow => {
    const repositories = factoryRepositoriesLine(row.repositories, resolve);
    const line = factoryFleetRowLine(row, resolve);
    const title = titles.get(JSON.stringify([row.environmentId, row.projectId])) ?? row.projectId;
    return {
      key: row.key,
      project: multipleEnvironments
        ? `${title} · ${environmentLabels.get(row.environmentId) ?? row.environmentId}`
        : title,
      item: row.title,
      nextAction: factoryTitleRestatesStatus(row.deliveryStatus, row.nextAction.title, resolve)
        ? undefined
        : row.nextAction.title,
      status: row.status,
      stage: factoryFleetRowStage(row),
      stages: row.stages,
      elapsed: factoryFleetRowElapsed(row, nowMs, resolve).text,
      line,
      lineIsSummary: repositories !== undefined && line === repositories,
      // A pull request waiting for its owner already reads as all of them in `line`.
      repositories: row.pullRequestLine === repositories ? undefined : repositories,
      forYou: row.needsYou !== undefined || row.pullRequestLine !== undefined,
      // A row whose move is Answer says that a reply answers it, on a line of its own.
      nextStep: row.answer?.reply ?? row.nextAction.step,
      facts: mobileFleetFacts(row.facts),
      target: mobileFleetRowTarget(row),
      fleet: row,
    };
  };
};

/** A fleet row's menu entry, in the order web's row menu lists them. */
export type MobileFleetRowMenuEntry =
  | "stop"
  | "runOnModel"
  | "openPullRequest"
  | "openThread"
  | "openItem"
  | "cancel";

/**
 * What a row's long press and more button offer, as web's row menu does: Stop, Run on another
 * model and Cancel by the row's state and this device's grants (no Cancel for a plan its Reject
 * ends), and the pull request and author thread once they exist. The row's own move, Resume among
 * them, is its button, not an entry here.
 */
export const mobileFleetRowMenu = (
  row: Pick<
    FactoryFleetRow,
    "controls" | "deliveryStatus" | "pullRequest" | "authorThreadId" | "readOnly" | "limitedModel"
  >,
  permitted: {
    readonly stop: boolean;
    readonly cancel: boolean;
    readonly reject: boolean;
    readonly runOnModel: boolean;
  },
): ReadonlyArray<MobileFleetRowMenuEntry> => {
  const entries: Array<MobileFleetRowMenuEntry> = [];
  if (!row.readOnly && row.controls.stop && permitted.stop) entries.push("stop");
  if (!row.readOnly && row.limitedModel !== undefined && permitted.runOnModel) {
    entries.push("runOnModel");
  }
  if (row.pullRequest?.url !== undefined) entries.push("openPullRequest");
  if (row.authorThreadId !== undefined) entries.push("openThread");
  entries.push("openItem");
  if (
    !row.readOnly &&
    row.controls.cancel &&
    permitted.cancel &&
    !(row.deliveryStatus === "waiting" && permitted.reject)
  ) {
    entries.push("cancel");
  }
  return entries;
};

/**
 * The delivery a confirmed cancel from a row ends, or null once the row no longer shows that
 * delivery, cannot cancel it, or would end a different family than the alert said.
 */
export const mobileFleetCancelTarget = (
  row: Pick<FactoryFleetRow, "deliveryId" | "family" | "controls">,
  openedFor: {
    readonly deliveryId: FactoryFleetRow["deliveryId"];
    readonly family: FactoryFleetRow["family"];
  },
): FactoryFleetRow["deliveryId"] | null =>
  row.deliveryId === openedFor.deliveryId && row.family === openedFor.family && row.controls.cancel
    ? row.deliveryId
    : null;
