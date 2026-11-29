import {
  FACTORY_FACT_NOT_READ,
  factoryFleet,
  type FactoryFleetEnvironment,
  type FactoryFleetRow,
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
        .filter(
          (fact) =>
            fact.key !== "delivery" &&
            fact.value !== FACTORY_FACT_NOT_READ &&
            !(fact.key === "queue" && fact.value === "Not set"),
        )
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
  return factoryFleet(environments, resolve).map((row) => {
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
      needsYou: row.needsYou,
      nextStep: row.nextAction.step,
      capacityNote: row.capacityNote,
      facts: mobileFleetFacts(row.facts),
      target: mobileFleetRowTarget(row),
    };
  });
}
