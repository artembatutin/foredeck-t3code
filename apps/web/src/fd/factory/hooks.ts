import { useAtom, useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  createFactoryFleetAtom,
  FACTORY_FLEET_INPUT,
  type FactoryFinishedEnvironment,
  factoryFleet,
  type FactoryStartSetupFix,
  factoryThreadStatus,
  factoryStartSetupSettings,
  type FactoryStatusPresentation,
  createFactoryIdleAtoms,
  createFactoryUpNextAtoms,
  type FactoryUpNextList,
  type FactoryUpNextProject,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, mSource, useMessages } from "gt-react";
import { useEffect } from "react";

import { readLocalApi } from "../../localApi";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { environmentSummaries } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  useReadableWorkEnvironments,
  useWorkReadable,
  useWorkToasts,
  workEnvironment,
} from "../work-management";
import {
  type FactoryDeliverTarget,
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
import { lastFactorySearch } from "../kept-place";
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

/** A created item whose Start dialog opens once its detail shows it, set by Create and deliver. */
const startRequestAtom = Atom.make<FactoryDeliverTarget | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("factory:start-request"),
);

/** Asks the item's detail, now or once it shows, to open its Start dialog. */
export function useRequestFactoryStartDialog(): (target: FactoryDeliverTarget) => void {
  return useAtomSet(startRequestAtom);
}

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
export const fleetAtom = Atom.readable(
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

/** One value per thread, so a sidebar row re-renders only when its own word or tone changes. */
const threadStatusAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.family((threadId: ThreadId) =>
    Atom.make((get) => factoryThreadStatus(get(fleetAtom).rows, { environmentId, threadId })).pipe(
      Atom.withEquality(Equal.equals),
      Atom.withLabel(`factory:thread-status:${environmentId}:${threadId}`),
    ),
  ),
);

const NO_THREAD_STATUS_ATOM = Atom.make(null);

/**
 * What the thread's delivery says on its row: the status word while its next move is the owner's,
 * or its stage on its running author's thread; null otherwise. See `factoryThreadStatus`.
 */
export function useFactoryThreadStatus(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
): Pick<FactoryStatusPresentation, "word" | "tone"> | null {
  return useAtomValue(
    threadId === null ? NO_THREAD_STATUS_ATOM : threadStatusAtom(environmentId)(threadId),
  );
}

/**
 * Reads the fleet's deliveries again. Every change Foredeck hears of already moves their epoch;
 * this is for what it cannot hear of, such as an assignee changed directly in a tracker.
 */
export function useRefreshFactoryFleet() {
  return useAtomRefresh(fleetAtom);
}

/**
 * Whether an item's Work source can mark items done. Null while unknown, where this session may not
 * read Work, and for a null `sourceId`, which reads nothing.
 */
export function useWorkSourceTakesDone(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  sourceId: WorkSourceId | null,
): boolean | null {
  const readable = useWorkReadable(environmentId);
  const { data, error } = useEnvironmentQuery(
    sourceId !== null && readable
      ? workEnvironment.sources({
          environmentId,
          input: { projectId, includeDisconnected: false },
        })
      : null,
  );
  const source = error === null ? data?.sources.find((found) => found.sourceId === sourceId) : null;
  return source == null ? null : source.capabilities.statuses.includes("done");
}

export type { FactoryUpNextList } from "@t3tools/client-runtime/fd/factory";

const upNextAtom = createFactoryUpNextAtoms({
  settings: (query) => factoryEnvironment.settings(query),
  sources: (query) => workEnvironment.sources(query),
  deliveries: (query) => factoryEnvironment.deliveries(query),
  pagedList: (input) => workEnvironment.pagedList(input),
  nextStatus: (query) => factoryEnvironment.nextStatus(query),
});

/**
 * The queued items of each project, in Factory's start order, for the projects whose Work this
 * session may read; a project with none is left out. A project whose start is set to You is kept,
 * so the screen can say its queue waits for its owner.
 */
export function useFactoryUpNext(
  projects: ReadonlyArray<FactoryUpNextProject>,
): ReadonlyArray<FactoryUpNextList> {
  const readable = new Set(useReadableWorkEnvironments());
  return useAtomValue(
    upNextAtom(projects.filter(({ environmentId }) => readable.has(environmentId))),
  );
}

const idleAtom = createFactoryIdleAtoms({
  sources: (query) => workEnvironment.sources(query),
  pagedList: (input) => workEnvironment.pagedList(input),
});

/**
 * What the given projects' open items wait on, for the line that says why nothing runs; null
 * while unread. Pass no projects unless nothing runs or is queued, so it reads nothing otherwise.
 */
export function useFactoryIdleCounts(projects: ReadonlyArray<FactoryUpNextProject>) {
  const readable = new Set(useReadableWorkEnvironments());
  return useAtomValue(
    idleAtom(projects.filter(({ environmentId }) => readable.has(environmentId))),
  );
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
 * The one start path of every Deliver entry point. Resolves to null once the
 * delivery started, counted as open until the deliveries list holds it, or to the refusal.
 */
export function useFactoryStart(): (
  target: FactoryDeliverTarget,
) => Promise<FactoryStartFailure | null> {
  const start = useAtomCommand(factoryEnvironment.start);
  const setStarted = useAtomSet(startedAtom);
  const setRefusal = useAtomSet(setupRefusalAtom);
  return async (target: FactoryDeliverTarget) => {
    const result = await start(factoryStartRequest(target));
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
) => Promise<FactoryStartFailure | null> {
  const read = useAtomCommand(factoryEnvironment.readSettings, { reportFailure: false });
  const save = useAtomCommand(factoryEnvironment.setSettings, { reportFailure: false });
  const start = useFactoryStart();
  return async (target, fix) => {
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
    return start(target);
  };
}

/** Reports the item the Work page's detail shows, for the palette, while the caller is mounted. */
export function useReportOpenWorkItem(item: FactoryOpenItem) {
  const setOpenItem = useAtomSet(openItemAtom);
  const [startRequest, setStartRequest] = useAtom(startRequestAtom);
  const { environmentId, projectId, itemRef, key, labels, openStart, resume, stop, cancel } = item;
  // A new array of the same labels on each render must not report the item again.
  const labelList = labels?.join("\n");
  const { sourceId, itemId } = itemRef;
  const startRequested =
    startRequest !== null &&
    startRequest.environmentId === environmentId &&
    startRequest.projectId === projectId &&
    startRequest.itemRef.sourceId === sourceId &&
    startRequest.itemRef.itemId === itemId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the Start dialog once for a request set outside this detail, which may arrive before or after it mounts
  useEffect(() => {
    if (!startRequested || openStart === undefined) return;
    setStartRequest(null);
    openStart();
  }, [startRequested, openStart, setStartRequest]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Holds this item's entry in the palette's open-item atom while mounted and withdraws it on unmount.
  useEffect(() => {
    const reported: FactoryOpenItem = {
      environmentId,
      projectId,
      itemRef: { sourceId, itemId },
      key,
      ...(labelList === undefined ? {} : { labels: labelList === "" ? [] : labelList.split("\n") }),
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
    labelList,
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
  const toasts = useWorkToasts();
  const open = factoryOpenPaletteAction(
    {
      supported,
      open: async () => {
        await navigate({ to: "/factory", search: lastFactorySearch() });
      },
    },
    messages,
  );
  const deliver = factoryPaletteActions(
    {
      openItem,
      destination,
      deliver: start,
      confirm: async (question) => (await readLocalApi()?.dialogs.confirm(question)) ?? false,
      report: (failure) => {
        toasts.add({
          type: "error",
          title:
            openItem === null
              ? mSource(msg("Could not deliver the item"))
              : mSource(msg`Could not deliver ${{ item: openItem.key }}`),
          description: failure,
        });
      },
    },
    messages,
  );
  return [...open, ...deliver, ...factoryDeliveryPaletteActions(openItem, messages)];
}
