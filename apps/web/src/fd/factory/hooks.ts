import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  createFactoryFleetAtom,
  FACTORY_FLEET_INPUT,
  type FactoryFinishedEnvironment,
  factoryFleet,
  factoryQueuedItems,
  type FactoryStartSetupFix,
  factoryThreadStatus,
  factoryStartSetupSettings,
  factoryUpNext,
} from "@t3tools/client-runtime/fd/factory";
import type { WorkPagedSource } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import {
  type WorkItemSummary,
  type WorkSource,
  type WorkSourceId,
  workSourceClosesOnMerge,
} from "@t3tools/contracts/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, useMessages } from "gt-react";
import { useEffect } from "react";

import { toastManager } from "../../components/ui/toast";
import { m } from "../../i18n/messages";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { environmentSummaries } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useReadableWorkEnvironments, useWorkReadable, workEnvironment } from "../work-management";
import {
  type FactoryDeliverTarget,
  type FactoryDeliveryKind,
  factoryErrorText,
  type FactoryStartedDelivery,
  factoryStartFailure,
  type FactoryStartFailure,
  factoryStartRequest,
  clearSetupRefusal,
  recordSetupRefusal,
  recordStarted,
  type FactorySetupRefusal,
  setupRefusalOf,
} from "./deliver";
import {
  factoryDeliveryPaletteActions,
  factoryOpenPaletteAction,
  type FactoryOpenItem,
  factoryPaletteActions,
} from "./palette";
import { factoryEnvironment } from "./state";

/** The deliveries starts in this session returned, shared by every Deliver entry point. */
const startedAtom = Atom.make<ReadonlyArray<FactoryStartedDelivery>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("factory:started"),
);

/** The item the Work page's detail shows; set by its Factory section while mounted. */
const openItemAtom = Atom.make<FactoryOpenItem | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("factory:open-work-item"),
);

const setupRefusalAtom = Atom.make<FactorySetupRefusal | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("factory:setup-refusal"),
);

/** What the server said when it last refused this target's start for setup; null otherwise. */
export function useFactorySetupRefusal(target: FactoryDeliverTarget): string | null {
  return setupRefusalOf(useAtomValue(setupRefusalAtom), target);
}

/** Drops a setup refusal of the project's items once this client saved its Factory settings. */
export function useClearFactorySetupRefusal(): (
  environmentId: EnvironmentId,
  projectId: ProjectId,
) => void {
  const setRefusal = useAtomSet(setupRefusalAtom);
  return (environmentId, projectId) =>
    setRefusal((current) => clearSetupRefusal(current, environmentId, projectId));
}

const UNSUPPORTED = Atom.make(false).pipe(Atom.withLabel("factory:unsupported"));

/** Whether any environment's server advertises Factory. */
const anySupportedAtom = Atom.make((get) =>
  [...get(environmentServerConfigsAtom).keys()].some((environmentId) =>
    get(factoryEnvironment.supported(environmentId)),
  ),
).pipe(Atom.withLabel("factory:any-supported"));

/**
 * Every connected environment's deliveries, read without a project, so each refetches on its
 * environment's change epoch and stays idle where Factory is not served; and the active ones as
 * the fleet. Environments come with their actual connection phases: a cached config outlives
 * its connection, and a Factory server that is not connected is named instead of read.
 */
const fleetStateAtom = createFactoryFleetAtom({
  environmentsAtom: environmentSummaries.environmentsAtom,
  supported: factoryEnvironment.supported,
  deliveries: (environmentId) =>
    factoryEnvironment.deliveries({ environmentId, input: FACTORY_FLEET_INPUT }),
});

// Refreshing it refreshes the deliveries it last read.
let fleetEnvironments: ReadonlyArray<EnvironmentId> = [];
const fleetAtom = Atom.readable(
  (get) => {
    const fleet = get(fleetStateAtom);
    fleetEnvironments = fleet.environments.map(({ environmentId }) => environmentId);
    return { ...fleet, rows: factoryFleet(fleet.environments) };
  },
  (refresh) => {
    for (const environmentId of fleetEnvironments) {
      refresh(factoryEnvironment.deliveries({ environmentId, input: FACTORY_FLEET_INPUT }));
    }
  },
).pipe(Atom.withLabel("factory:fleet-rows"));

/** Whether any environment advertises Factory, for the sidebar's and the palette's entries. */
export function useFactorySupported(): boolean {
  return useAtomValue(anySupportedAtom);
}

/** The Factory view's fleet: active deliveries across environments, needing you first. */
export function useFactoryFleet() {
  return useAtomValue(fleetAtom);
}

/**
 * The fleet's environments' deliveries that ended at or after `endedSince`, each read on its own
 * and refetched on its environment's change epoch, so a delivery that ends joins them.
 */
const finishedAtom = Atom.family((endedSince: string) =>
  Atom.make((get): ReadonlyArray<FactoryFinishedEnvironment> =>
    get(fleetStateAtom).environments.map(({ environmentId }) => {
      const result = get(factoryEnvironment.finished({ environmentId, input: { endedSince } }));
      const finished = Option.getOrNull(AsyncResult.value(result));
      return {
        environmentId,
        deliveries: finished?.deliveries ?? null,
        done: finished?.done,
        cancelled: finished?.cancelled,
      };
    }),
  ).pipe(Atom.withLabel(`factory:finished:${endedSince}`)),
);

/** What the Factory view lists as finished: the fleet's deliveries that ended since `endedSince`. */
export function useFactoryFinished(endedSince: string): ReadonlyArray<FactoryFinishedEnvironment> {
  return useAtomValue(finishedAtom(endedSince));
}

/** One value per thread, so a sidebar row re-renders only when its own word changes. */
const threadStatusAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.family((threadId: ThreadId) =>
    Atom.make((get) => factoryThreadStatus(get(fleetAtom).rows, { environmentId, threadId })).pipe(
      Atom.withLabel(`factory:thread-status:${environmentId}:${threadId}`),
    ),
  ),
);

/** The status word of the thread's delivery while its next move is the owner's; null otherwise. */
export function useFactoryThreadStatus(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): string | null {
  return useAtomValue(threadStatusAtom(environmentId)(threadId));
}

/**
 * Reads the fleet's deliveries again. Every change Foredeck hears of already moves their epoch;
 * this is for what it cannot hear of, such as an assignee changed directly in a tracker.
 */
export function useRefreshFactoryFleet() {
  return useAtomRefresh(fleetAtom);
}

const NO_QUEUE_LISTS = Atom.make<ReadonlyArray<WorkPagedSource> | null>(null);

/**
 * The project's queued items, from the first page of each Work source; null while unknown, where
 * this session may not read Work, and while `enabled` is false, which reads nothing.
 */
export function useFactoryQueuedItems(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  enabled: boolean,
) {
  const readable = useWorkReadable(environmentId);
  const sourcesQuery = useEnvironmentQuery(
    enabled && readable
      ? workEnvironment.sources({
          environmentId,
          input: { projectId, includeDisconnected: false },
        })
      : null,
  );
  const sources = sourcesQuery.error === null ? sourcesQuery.data?.sources : undefined;
  const lists = useAtomValue(
    !enabled || !readable || sources === undefined
      ? NO_QUEUE_LISTS
      : workEnvironment.pagedList({
          environmentId,
          sources: sources.map(({ sourceId, kind }) => ({ sourceId, kind })),
          statuses: ["todo"],
          labels: [FACTORY_AUTOPILOT_LABEL],
          pageCount: 1,
        }),
  );
  return factoryQueuedItems(lists);
}

/**
 * Whether the Work source is set to close its items on merge; null while unknown, where this
 * session may not read Work, and while `enabled` is false, which reads nothing.
 */
export function useWorkSourceClosesOnMerge(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  sourceId: WorkSourceId,
  enabled: boolean,
): boolean | null {
  const readable = useWorkReadable(environmentId);
  const { data, error } = useEnvironmentQuery(
    enabled && readable
      ? workEnvironment.sources({
          environmentId,
          input: { projectId, includeDisconnected: false },
        })
      : null,
  );
  const source = error === null ? data?.sources.find((found) => found.sourceId === sourceId) : null;
  return source == null ? null : workSourceClosesOnMerge(source.config);
}

/** A project's queued items in the order Factory starts them, each with its Work source. */
export interface FactoryUpNextList {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly rows: ReadonlyArray<{ readonly item: WorkItemSummary; readonly source: WorkSource }>;
  /** A source has a further page, so more items are queued than listed. */
  readonly more: boolean;
}

interface UpNextProject {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

// Keyed by a canonical string so every render of the same projects shares one atom. It reads the
// queries the Work page and the fleet read, which refetch on their epochs, so it never polls.
const upNextFamily = Atom.family((key: string) => {
  const projects = JSON.parse(key) as ReadonlyArray<UpNextProject>;
  return Atom.make((get): ReadonlyArray<FactoryUpNextList> =>
    projects.flatMap(({ environmentId, projectId }) => {
      const settings = AsyncResult.value(
        get(factoryEnvironment.settings({ environmentId, input: { projectId } })),
      );
      if (Option.isNone(settings) || settings.value.pipeline.start !== "automatic") return [];
      const sourceList = AsyncResult.value(
        get(
          workEnvironment.sources({
            environmentId,
            input: { projectId, includeDisconnected: false },
          }),
        ),
      );
      const deliveries = AsyncResult.value(
        get(factoryEnvironment.deliveries({ environmentId, input: FACTORY_FLEET_INPUT })),
      );
      if (Option.isNone(sourceList) || Option.isNone(deliveries)) return [];
      const { sources } = sourceList.value;
      const lists = get(
        workEnvironment.pagedList({
          environmentId,
          sources: sources.map(({ sourceId, kind }) => ({ sourceId, kind })),
          statuses: ["todo"],
          labels: [FACTORY_AUTOPILOT_LABEL],
          pageCount: 1,
        }),
      );
      // Pages keep their items while they refetch, so the list stays put on every Work change.
      if (lists.some(({ pages }) => pages.failed)) return [];
      const bySource = new Map(sources.map((source) => [source.sourceId, source]));
      const rows = factoryUpNext(
        lists.flatMap(({ pages }) => pages.items),
        deliveries.value.deliveries.filter((delivery) => delivery.projectId === projectId),
      ).flatMap((item) => {
        const source = bySource.get(item.ref.sourceId);
        return source === undefined ? [] : [{ item, source }];
      });
      if (rows.length === 0) return [];
      return [
        {
          environmentId,
          projectId,
          rows,
          more: lists.some(({ pages }) => pages.nextCursor !== null),
        },
      ];
    }),
  ).pipe(Atom.withLabel("factory:up-next"));
});

/**
 * The queued items of each project that starts deliveries by itself, in Factory's start order,
 * for the projects whose Work this session may read; a project with none is left out.
 */
export function useFactoryUpNext(
  projects: ReadonlyArray<UpNextProject>,
): ReadonlyArray<FactoryUpNextList> {
  const readable = new Set(useReadableWorkEnvironments());
  const key = JSON.stringify(
    projects
      .filter(({ environmentId }) => readable.has(environmentId))
      .map(({ environmentId, projectId }) => ({ environmentId, projectId })),
  );
  return useAtomValue(upNextFamily(key));
}

/** What the shared Deliver rule reads of a target's destination; idle without a target. */
export function useFactoryDeliverState(target: FactoryDeliverTarget | null) {
  const environmentId = target?.environmentId ?? null;
  const supported = useAtomValue(
    environmentId === null ? UNSUPPORTED : factoryEnvironment.supported(environmentId),
  );
  const planning = useAtomValue(
    environmentId === null ? UNSUPPORTED : factoryEnvironment.planning(environmentId),
  );
  const connected = useConnectedEnvironmentIds().some((id) => id === environmentId);
  const startPermitted = useAtomValue(factoryEnvironment.start.permissionAtom(environmentId));
  const deliveriesQuery = useEnvironmentQuery(
    target === null
      ? null
      : factoryEnvironment.deliveries({
          environmentId: target.environmentId,
          input: { projectId: target.projectId },
        }),
  );
  const started = useAtomValue(startedAtom);
  return {
    destination: {
      supported,
      planning,
      connected,
      startPermitted,
      deliveries: deliveriesQuery.data?.deliveries ?? null,
      started,
    },
    deliveriesQuery,
  };
}

/**
 * The one start path of every Deliver entry point, single or parent. Resolves to null once the
 * delivery started, counted as open until the deliveries list holds it, or to the refusal.
 */
export function useFactoryStart(): (
  target: FactoryDeliverTarget,
  kind?: FactoryDeliveryKind,
) => Promise<FactoryStartFailure | null> {
  const start = useAtomCommand(factoryEnvironment.start);
  const setStarted = useAtomSet(startedAtom);
  const setRefusal = useAtomSet(setupRefusalAtom);
  return async (target: FactoryDeliverTarget, kind?: FactoryDeliveryKind) => {
    const result = await start(factoryStartRequest(target, kind));
    const failure = result._tag === "Failure" ? factoryStartFailure(result.cause) : null;
    setRefusal((current) => recordSetupRefusal(current, target, failure));
    if (result._tag === "Failure") return failure;
    setStarted((started) => recordStarted(started, target.environmentId, result.value));
    return null;
  };
}

/**
 * "Save and deliver" of the start dialog: reads the project's settings again, saves them with only
 * the fix replaced, then starts. Resolves like `useFactoryStart`; nothing starts after a failed
 * read or save.
 */
export function useFactorySetupStart(): (
  target: FactoryDeliverTarget,
  fix: FactoryStartSetupFix,
  kind?: FactoryDeliveryKind,
) => Promise<FactoryStartFailure | null> {
  const read = useAtomCommand(factoryEnvironment.readSettings, { reportFailure: false });
  const save = useAtomCommand(factoryEnvironment.setSettings, { reportFailure: false });
  const start = useFactoryStart();
  return async (target, fix, kind) => {
    const { environmentId, projectId } = target;
    const fresh = await read({ environmentId, input: { projectId } });
    if (fresh._tag === "Failure")
      return { message: factoryErrorText(fresh.cause), needsSetup: false };
    const stored = await save({
      environmentId,
      input: { projectId, settings: factoryStartSetupSettings(fresh.value, fix) },
    });
    if (stored._tag === "Failure") {
      return { message: factoryErrorText(stored.cause), needsSetup: false };
    }
    return start(target, kind);
  };
}

/** Reports the item the Work page's detail shows, for the palette, while the caller is mounted. */
export function useReportOpenWorkItem(item: FactoryOpenItem) {
  const setOpenItem = useAtomSet(openItemAtom);
  const { environmentId, projectId, itemRef, key, openStart, resume, stop, cancel } = item;
  const { sourceId, itemId } = itemRef;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Holds this item's entry in the palette's open-item atom while mounted and withdraws it on unmount.
  useEffect(() => {
    const reported: FactoryOpenItem = {
      environmentId,
      projectId,
      itemRef: { sourceId, itemId },
      key,
      openStart,
      resume,
      stop,
      cancel,
    };
    setOpenItem(reported);
    // Another item's detail may have reported itself first; only this report is withdrawn.
    return () => setOpenItem((current) => (current === reported ? null : current));
  }, [
    cancel,
    environmentId,
    itemId,
    key,
    openStart,
    projectId,
    resume,
    setOpenItem,
    sourceId,
    stop,
  ]);
}

/** The command palette's Factory actions; mounted by the palette. */
export function useFactoryPaletteActions() {
  const supported = useFactorySupported();
  const navigate = useNavigate();
  const messages = useMessages();
  const openItem = useAtomValue(openItemAtom);
  const { destination } = useFactoryDeliverState(openItem);
  const start = useFactoryStart();
  const open = factoryOpenPaletteAction(
    {
      supported,
      open: async () => {
        await navigate({ to: "/factory" });
      },
    },
    messages,
  );
  const deliver = factoryPaletteActions(
    {
      openItem,
      destination,
      deliver: start,
      report: (failure) => {
        toastManager.add({
          type: "error",
          title:
            openItem === null
              ? m(msg("Could not deliver the item"))
              : m(msg`Could not deliver ${{ item: openItem.key }}`),
          description: failure,
        });
      },
    },
    messages,
  );
  return [...open, ...deliver, ...factoryDeliveryPaletteActions(openItem, messages)];
}
