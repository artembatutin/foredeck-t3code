import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  FACTORY_AUTOPILOT_LABEL,
  type FactoryDelivery,
  type FactoryNextStatus,
} from "@t3tools/contracts/fd/factory";
import {
  workItemAtPickup,
  type WorkItemSummary,
  workItemRefString,
  type WorkSource,
} from "@t3tools/contracts/fd/work-management";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { WorkPagedListInput, WorkPagedSource } from "../work-management/index.ts";

import { FACTORY_FLEET_INPUT } from "./fleet.ts";
import { factoryLiftedBefore, factoryUpNext } from "./upNext.ts";

/** A project's queued items in the order Factory starts them, each with its Work source. */
export interface FactoryUpNextList {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  /** Who starts its deliveries: with "owner", its queued items wait to be started by hand. */
  readonly start: "owner" | "automatic";
  /** `before` names the item waiting on one whose priority moves it ahead of its own. */
  readonly rows: ReadonlyArray<{
    readonly item: WorkItemSummary;
    readonly source: WorkSource;
    readonly before?: string;
  }>;
  /** A source has a further page, so more items are queued than listed. */
  readonly more: boolean;
  /**
   * A source could not be read here or by Factory's last start, so items may be queued that are
   * not listed. A list with no rows is kept only then, while Factory says what holds its queue.
   */
  readonly unread: boolean;
}

export interface FactoryUpNextProject {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

type Query<A> = Atom.Atom<AsyncResult.AsyncResult<A, unknown>>;
type ProjectInput = {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly projectId: ProjectId };
};

/** Factory's last start found something that keeps the queue from starting. */
const factoryHoldsQueue = (status: FactoryNextStatus | null): boolean =>
  status !== null &&
  status.attempt.type !== "started" &&
  !(status.attempt.type === "nothing_ready" && !status.attempt.incomplete);

/** What the Up next lists read; each client passes its Factory and Work atoms. */
interface FactoryUpNextSources {
  readonly settings: (
    project: ProjectInput,
  ) => Query<{ readonly pipeline: { readonly start: "owner" | "automatic" } }>;
  readonly sources: (query: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly projectId: ProjectId; readonly includeDisconnected: boolean };
  }) => Query<{ readonly sources: ReadonlyArray<WorkSource> }>;
  readonly deliveries: (query: {
    readonly environmentId: EnvironmentId;
    readonly input: typeof FACTORY_FLEET_INPUT;
  }) => Query<{ readonly deliveries: ReadonlyArray<FactoryDelivery> }>;
  readonly pagedList: (input: WorkPagedListInput) => Atom.Atom<ReadonlyArray<WorkPagedSource>>;
  /** What the project's last automatic start found; its order holds without it. */
  readonly nextStatus: (project: ProjectInput) => Query<FactoryNextStatus | null>;
}

/**
 * The queued items of each given project, in Factory's start order; a project with none is left
 * out. A project whose start is set to You is kept, so a screen can say its queue waits for its
 * owner. It reads the queries the Work and Factory screens read, which refetch on their epochs, so
 * it never polls; projects are keyed canonically so every render of the same ones shares one atom.
 */
export const createFactoryUpNextAtoms = (read: FactoryUpNextSources) => {
  const family = Atom.family((key: string) => {
    const projects = JSON.parse(key) as ReadonlyArray<FactoryUpNextProject>;
    return Atom.make((get): ReadonlyArray<FactoryUpNextList> =>
      projects.flatMap(({ environmentId, projectId }) => {
        const settings = AsyncResult.value(
          get(read.settings({ environmentId, input: { projectId } })),
        );
        if (Option.isNone(settings)) return [];
        const sourceList = AsyncResult.value(
          get(read.sources({ environmentId, input: { projectId, includeDisconnected: false } })),
        );
        const deliveries = AsyncResult.value(
          get(read.deliveries({ environmentId, input: FACTORY_FLEET_INPUT })),
        );
        if (Option.isNone(sourceList) || Option.isNone(deliveries)) return [];
        const { sources } = sourceList.value;
        const lists = get(
          read.pagedList({
            environmentId,
            sources: sources.map(({ sourceId, kind }) => ({ sourceId, kind })),
            statuses: ["todo"],
            labels: [FACTORY_AUTOPILOT_LABEL],
            pageCount: 1,
          }),
        );
        // Pages keep their items while they refetch, so the list stays put on every Work change.
        // A source that failed leaves its own items out, never the others'.
        const readable = lists.filter(({ pages }) => !pages.failed);
        const bySource = new Map(sources.map((source) => [source.sourceId, source]));
        const nextStatus = AsyncResult.value(
          get(read.nextStatus({ environmentId, input: { projectId } })),
        );
        // As Factory's queue does, only the items waiting in their source's pickup status.
        const items = readable.flatMap(({ pages }) =>
          pages.items.filter((item) => {
            const source = bySource.get(item.ref.sourceId);
            return source === undefined || workItemAtPickup(source.config, item);
          }),
        );
        const lifted = factoryLiftedBefore(items);
        const rows = factoryUpNext(
          items,
          deliveries.value.deliveries.filter((delivery) => delivery.projectId === projectId),
          Option.isSome(nextStatus) ? (nextStatus.value?.overlapping ?? []) : [],
        ).flatMap((item) => {
          const source = bySource.get(item.ref.sourceId);
          const before = lifted.get(workItemRefString(item.ref));
          return source === undefined
            ? []
            : [{ item, source, ...(before === undefined ? {} : { before }) }];
        });
        const status = Option.isSome(nextStatus) ? nextStatus.value : null;
        const unread =
          readable.length < lists.length ||
          (status?.attempt.type === "nothing_ready" && status.attempt.incomplete);
        if (rows.length === 0 && !(unread && factoryHoldsQueue(status))) return [];
        return [
          {
            environmentId,
            projectId,
            start: settings.value.pipeline.start,
            rows,
            more: readable.some(({ pages }) => pages.nextCursor !== null),
            unread,
          },
        ];
      }),
    ).pipe(Atom.withLabel("factory:up-next"));
  });
  return (projects: ReadonlyArray<FactoryUpNextProject>) =>
    family(
      JSON.stringify(
        projects.map(({ environmentId, projectId }) => ({ environmentId, projectId })),
      ),
    );
};
