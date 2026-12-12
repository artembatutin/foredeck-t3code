import {
  FACTORY_FACT_NOT_READ,
  factoryFleet,
  type FactoryFleetEnvironment,
  factoryFleetGroups,
  type FactoryFleetRow,
  factorySummaryParts,
  type FactorySummaryPart,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

import { m, type MessageResolver } from "../../i18n/messages";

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
  /** What it comes to now. */
  readonly nextAction: string;
  readonly status: string;
  readonly stage: string | undefined;
  /** Why it waits on its owner, or the line of a pull request that waits for them. */
  readonly needsYou: string | undefined;
  /** A blocked delivery's step for its reason, under that reason. */
  readonly nextStep: string | undefined;
  readonly capacityNote: string | undefined;
  /** The item's Work status, queue priority and assignee on one line. */
  readonly facts: string;
  readonly target: MobileFleetTarget;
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
): ReadonlyArray<MobileFleetRow> {
  return factoryFleet(environments, resolve).map(mobileFleetRowNamer(environments, labels));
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
): {
  readonly items: ReadonlyArray<MobileFleetListItem>;
  readonly summary: ReadonlyArray<FactorySummaryPart>;
} {
  const fleet = factoryFleet(environments, resolve);
  const groups = factoryFleetGroups(fleet);
  const name = mobileFleetRowNamer(environments, labels);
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
    const title = titles.get(JSON.stringify([row.environmentId, row.projectId])) ?? row.projectId;
    return {
      key: row.key,
      project: multipleEnvironments
        ? `${title} · ${environmentLabels.get(row.environmentId) ?? row.environmentId}`
        : title,
      item: row.title,
      nextAction: row.nextAction.title,
      status: row.status,
      stage: row.stage,
      needsYou: row.needsYou ?? row.pullRequestLine,
      nextStep: row.nextAction.step,
      capacityNote: row.capacityNote,
      facts: mobileFleetFacts(row.facts),
      target: mobileFleetRowTarget(row),
    };
  };
};
