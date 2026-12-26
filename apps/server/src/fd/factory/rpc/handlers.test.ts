/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  FACTORY_WS_METHODS,
  type FactoryCommandDiscovery,
  type FactoryCommandValidation,
  FactoryDeliveryId,
  FactoryError,
  type FactoryNextStatus,
  FactorySettingsSetInput,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, type WorkItemRef, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as ServerRuntimeStartup from "../../../serverRuntimeStartup.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import { type WorkDomainError, WorkService } from "../../work-management/index.ts";
import * as FactoryAutoStart from "../FactoryAutoStart.ts";
import * as FactoryChanges from "../FactoryChanges.ts";
import * as FactoryChildren from "../FactoryChildren.ts";
import * as FactoryCommandSetup from "../FactoryCommandSetup.ts";
import * as FactoryPlanning from "../FactoryPlanning.ts";
import * as FactoryReview from "../FactoryReview.ts";
import * as FactoryBuildBehind from "../FactoryBuildBehind.ts";
import * as FactoryMainCheck from "../FactoryMainCheck.ts";
import * as FactoryService from "../FactoryService.ts";
import * as FactorySettings from "../FactorySettings.ts";
import * as FactoryThreadEffects from "../FactoryThreadEffects.ts";
import * as FactoryWorker from "../FactoryWorker.ts";
import * as Factory from "../index.ts";
import { FactoryStoreError } from "../persistence/errors.ts";
import * as FactoryDeliveryStore from "../persistence/FactoryDeliveryStore.ts";
import { queuedDeliveryState } from "../pipeline/state.ts";
import { idleAutoStart } from "../testkit/autoStart.ts";
import { unusedCommandSetup as commands } from "../testkit/commandSetup.ts";
import { wsHandlers } from "./handlers.ts";
import { requireRoleModel } from "../testkit/roleModel.ts";

const noMainCheck = FactoryMainCheck.FactoryMainCheck.of({
  run: () => Effect.die("The main check is not run in this test."),
  start: () => Effect.die("The main check is not run in this test."),
  mark: () => Effect.void,
  unmark: () => Effect.void,
  pending: () => Effect.succeedNone,
  changes: Stream.make(0),
});

const noBuildBehind = FactoryBuildBehind.FactoryBuildBehind.of({ get: () => Effect.succeed(0) });

const alpha = ProjectId.make("project-alpha");
const beta = ProjectId.make("project-beta");
const sourceId = WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");
const itemRef = (itemId: string): WorkItemRef => ({ sourceId, itemId: WorkItemId.make(itemId) });
const deliveryId = FactoryDeliveryId.make("delivery-1");

/** Runs every command at once, as a server past its startup does. */
const readyStartup = ServerRuntimeStartup.ServerRuntimeStartup.of({
  awaitCommandReady: Effect.void,
  markHttpListening: Effect.void,
  enqueueCommand: (effect) => effect,
});

const encodeError = Schema.encodeSync(FactoryError);
const isFactoryError = Schema.is(FactoryError);
const decodeSettingsSet = Schema.decodeSync(FactorySettingsSetInput);

/** The error as the RPC sends it, after checking it is the wire error at all. */
const onTheWire = (error: unknown) => {
  expect(isFactoryError(error)).toBe(true);
  return encodeError(error as FactoryError);
};

describe("what a client's reads follow", () => {
  const unset = Effect.die("not called in this test");
  const settings = FactorySettings.FactorySettings.of({
    get: () => unset,
    savedVerify: () => unset,
    set: () => unset,
    requireDeliverySettings: () => unset,
    mainCheck: () => unset,
    recordMainCheck: () => unset,
  });

  it.effect(
    "is the epoch that also moves for a listing, the last automatic start and a running main check",
    () =>
      Effect.gen(function* () {
        const listing = yield* SubscriptionRef.make(7);
        const status = yield* SubscriptionRef.make(0);
        const checking = yield* SubscriptionRef.make(0);
        const factory = new Proxy(
          {
            subscribe: Stream.die("Factory's own epoch misses a Work edit or a queue rank."),
            listingChanges: SubscriptionRef.changes(listing),
          },
          {
            get: (target, key) =>
              key in target ? target[key as keyof typeof target] : () => unset,
          },
        ) as unknown as FactoryService.FactoryService["Service"];
        const rpc = wsHandlers({
          factory,
          settings,
          commands,
          mainCheck: FactoryMainCheck.FactoryMainCheck.of({
            ...noMainCheck,
            changes: SubscriptionRef.changes(checking),
          }),
          buildBehind: noBuildBehind,
          startup: readyStartup,
          autoStart: FactoryAutoStart.FactoryAutoStart.of({
            ...idleAutoStart,
            statusChanges: SubscriptionRef.changes(status),
          }),
        });
        const values = yield* Queue.unbounded<number>();
        yield* rpc[FACTORY_WS_METHODS.factoryDeliveriesSubscribe]().pipe(
          Stream.runForEach((value) => Queue.offer(values, value)),
          Effect.forkScoped,
        );
        expect(yield* Queue.take(values)).toBe(7);
        yield* SubscriptionRef.set(listing, 8);
        expect(yield* Queue.take(values)).toBe(8);
        yield* SubscriptionRef.set(status, 1);
        expect(yield* Queue.take(values)).toBe(9);
        yield* SubscriptionRef.set(checking, 1);
        expect(yield* Queue.take(values)).toBe(10);
      }).pipe(Effect.scoped),
  );

  it.effect("answers null for the next start before any attempt, then the last one's answer", () =>
    Effect.gen(function* () {
      const answers = new Map<ProjectId, FactoryNextStatus>();
      const rpc = wsHandlers({
        factory: new Proxy(
          {},
          { get: () => () => unset },
        ) as unknown as FactoryService.FactoryService["Service"],
        settings,
        commands,
        mainCheck: noMainCheck,
        buildBehind: noBuildBehind,
        startup: readyStartup,
        autoStart: FactoryAutoStart.FactoryAutoStart.of({
          ...idleAutoStart,
          status: (projectId) => Effect.succeed(Option.fromUndefinedOr(answers.get(projectId))),
        }),
      });
      const status = (projectId: ProjectId) =>
        rpc[FACTORY_WS_METHODS.factoryNextStatus]({ projectId });
      expect(yield* status(alpha)).toBeNull();

      const atLimit: FactoryNextStatus = {
        attempt: { type: "at_limit", active: 2, limit: 2 },
        finishedAt: "2026-12-05T10:00:00.000Z",
      };
      answers.set(alpha, atLimit);
      expect(yield* status(alpha)).toStrictEqual(atLimit);
      expect(yield* status(beta)).toBeNull();
    }),
  );
});

describe("what the settings form asks of a checkout", () => {
  const unset = Effect.die("not called in this test");
  const factory = new Proxy(
    {},
    { get: () => () => unset },
  ) as unknown as FactoryService.FactoryService["Service"];
  const settings = FactorySettings.FactorySettings.of({
    get: () => unset,
    savedVerify: () => unset,
    set: () => unset,
    requireDeliverySettings: () => unset,
    mainCheck: () => unset,
    recordMainCheck: () => unset,
  });
  const command = { executable: "pnpm", args: ["run", "test"] };

  it.effect("hands each method to its one service method and answers what that says", () =>
    Effect.gen(function* () {
      const asked: Array<unknown> = [];
      const discovery: FactoryCommandDiscovery = {
        scripts: "none",
        packageManager: null,
        lockfiles: [],
        defaultSetup: null,
        proposals: [],
        omittedScripts: 0,
      };
      const validation: FactoryCommandValidation = {
        status: "found",
        resolvedPath: "/bin/x",
        message: "Found.",
      };
      const rpc = wsHandlers({
        factory,
        settings,
        commands: FactoryCommandSetup.FactoryCommandSetup.of({
          discover: (projectId) => {
            asked.push(projectId);
            return Effect.succeed(discovery);
          },
          validate: (input) => {
            asked.push(input);
            return Effect.succeed(validation);
          },
        }),
        mainCheck: noMainCheck,
        buildBehind: noBuildBehind,
        autoStart: idleAutoStart,
        startup: readyStartup,
      });
      expect(yield* rpc[FACTORY_WS_METHODS.factoryCommandsDiscover]({ projectId: alpha })).toBe(
        discovery,
      );
      expect(
        yield* rpc[FACTORY_WS_METHODS.factoryCommandsValidate]({ projectId: alpha, command }),
      ).toBe(validation);
      expect(asked).toEqual([alpha, { projectId: alpha, command }]);
    }),
  );

  it.effect("maps a project it does not have to the wire's error, from both", () =>
    Effect.gen(function* () {
      const missing = new FactoryThreadEffects.FactoryProjectMissingError({ projectId: alpha });
      const rpc = wsHandlers({
        factory,
        settings,
        commands: FactoryCommandSetup.FactoryCommandSetup.of({
          discover: () => Effect.fail(missing),
          validate: () => Effect.fail(missing),
        }),
        mainCheck: noMainCheck,
        buildBehind: noBuildBehind,
        autoStart: idleAutoStart,
        startup: readyStartup,
      });
      const notFound = { _tag: "FactoryError", reason: "not_found" };
      expect(
        onTheWire(
          yield* Effect.flip(rpc[FACTORY_WS_METHODS.factoryCommandsDiscover]({ projectId: alpha })),
        ),
      ).toMatchObject(notFound);
      expect(
        onTheWire(
          yield* Effect.flip(
            rpc[FACTORY_WS_METHODS.factoryCommandsValidate]({ projectId: alpha, command }),
          ),
        ),
      ).toMatchObject(notFound);
    }),
  );
});

describe("Factory RPC errors", () => {
  const unexpected = Effect.die("not called in this test");
  const stubFactory = (
    overrides: Partial<FactoryService.FactoryService["Service"]>,
  ): FactoryService.FactoryService["Service"] =>
    FactoryService.FactoryService.of({
      start: () => unexpected,
      answerInThread: () => unexpected,
      startNext: () => unexpected,
      projectOverview: () => unexpected,
      queue: () => unexpected,
      repairDrift: () => unexpected,
      notStarted: () => unexpected,
      overlapping: () => unexpected,
      get: () => unexpected,
      list: () => unexpected,
      getForClient: () => unexpected,
      listForClients: () => unexpected,
      listFinished: () => unexpected,
      refusedTurnActions: () => unexpected,
      listByItem: () => unexpected,
      stop: () => unexpected,
      resume: () => unexpected,
      cancel: () => unexpected,
      closeItemOnMerge: () => unexpected,
      merge: () => unexpected,
      runOnModel: () => unexpected,
      redispatch: () => unexpected,
      ensureDeferred: () => unexpected,
      turnRunState: () => unexpected,
      familyRequests: () => unexpected,
      pendingRequests: unexpected,
      familyRoot: () => unexpected,
      reviewedRefusal: () => unexpected,
      requestOwnership: () => unexpected,
      activity: () => unexpected,
      updatePlan: () => unexpected,
      approvePlan: () => unexpected,
      rejectPlan: () => unexpected,
      replan: () => unexpected,
      submitPlan: () => unexpected,
      submitDone: () => unexpected,
      askOwner: () => unexpected,
      submitReview: () => unexpected,
      resolveReviewedExecution: () => unexpected,
      previewReviewedExecution: () => unexpected,
      reviewedExecutionHolds: () => unexpected,
      amendReviewedAllowance: () => unexpected,
      rebindReviewed: () => unexpected,
      resumeOwedByReview: () => unexpected,
      retryUnreadableBases: unexpected,
      subscribe: Stream.die("not called in this test"),
      listingChanges: Stream.die("not called in this test"),
      ...overrides,
    });
  const stubSettings = FactorySettings.FactorySettings.of({
    get: (projectId) =>
      Effect.fail(
        new FactorySettings.FactorySettingsStorageError({
          operation: "get",
          projectId,
          cause: new Error("SQLITE_IOERR: disk I/O error in /home/owner/.t3/userdata/state.sqlite"),
        }),
      ),
    savedVerify: () => unexpected,
    set: () => unexpected,
    requireDeliverySettings: () => unexpected,
    mainCheck: () => unexpected,
    recordMainCheck: () => unexpected,
  });
  const handlersOver = (
    factory: Partial<FactoryService.FactoryService["Service"]>,
    startup = readyStartup,
  ) =>
    wsHandlers({
      factory: stubFactory(factory),
      settings: stubSettings,
      commands,
      mainCheck: noMainCheck,
      buildBehind: noBuildBehind,
      autoStart: idleAutoStart,
      startup,
    });
  type Handlers = ReturnType<typeof handlersOver>;
  interface ErrorCase {
    readonly name: string;
    readonly handlers: Handlers;
    readonly call: (handlers: Handlers) => Effect.Effect<object, FactoryError>;
    readonly wire: ReturnType<typeof encodeError>;
  }
  const storageCause = new Error("SQLITE_BUSY: database is locked at /home/owner/.t3/userdata");

  const errorCases: ReadonlyArray<ErrorCase> = [
    {
      name: "a start without a verify command",
      handlers: handlersOver({
        start: () =>
          Effect.fail(new FactorySettings.FactoryVerifyCommandMissingError({ projectId: alpha })),
      }),
      call: (handlers) =>
        handlers[FACTORY_WS_METHODS.factoryDeliveriesStart]({ itemRef: itemRef("fd-aaaaaa") }),
      wire: {
        _tag: "FactoryError",
        reason: "not_configured",
        message:
          "Set a verify command in the project's Factory settings before starting a delivery.",
      },
    },
    {
      name: "a start with no model chosen for the role it launches",
      handlers: handlersOver({
        start: () =>
          Effect.fail(
            new FactoryThreadEffects.FactoryModelMissingError({
              projectId: alpha,
              role: "planner",
            }),
          ),
      }),
      call: (handlers) =>
        handlers[FACTORY_WS_METHODS.factoryDeliveriesStart]({ itemRef: itemRef("fd-aaaaaa") }),
      wire: {
        _tag: "FactoryError",
        reason: "model_missing",
        message:
          "No model is chosen for Factory's planner. Choose the planner's model in the project's Factory settings, or set the project's default model, before starting a delivery.",
      },
    },
    {
      name: "a start of an item with an active delivery",
      handlers: handlersOver({
        start: ({ itemRef: ref }) =>
          Effect.fail(new FactoryDeliveryStore.FactoryDeliveryActive({ itemRef: ref, deliveryId })),
      }),
      call: (handlers) =>
        handlers[FACTORY_WS_METHODS.factoryDeliveriesStart]({ itemRef: itemRef("fd-aaaaaa") }),
      wire: {
        _tag: "FactoryError",
        reason: "conflict",
        message: "This Work item already has a Factory delivery that is not done or cancelled.",
        deliveryId,
      },
    },
    {
      name: "a resume of a cancelled delivery",
      handlers: handlersOver({
        resume: (id) =>
          Effect.fail(
            new FactoryService.FactoryResumeRefusedError({ deliveryId: id, status: "cancelled" }),
          ),
      }),
      call: (handlers) => handlers[FACTORY_WS_METHODS.factoryDeliveriesResume]({ deliveryId }),
      wire: {
        _tag: "FactoryError",
        reason: "refused",
        message: "Only a stopping, stopped or blocked delivery can resume; this one is cancelled.",
        deliveryId,
      },
    },
    {
      name: "a stop of a blocked delivery",
      handlers: handlersOver({
        stop: (id) =>
          Effect.fail(
            new FactoryService.FactoryStopRefusedError({ deliveryId: id, status: "blocked" }),
          ),
      }),
      call: (handlers) => handlers[FACTORY_WS_METHODS.factoryDeliveriesStop]({ deliveryId }),
      wire: {
        _tag: "FactoryError",
        reason: "refused",
        message: "Only a running delivery can stop after its step; this one is blocked.",
        deliveryId,
      },
    },
    {
      name: "a cancel of a done delivery",
      handlers: handlersOver({
        cancel: (id) =>
          Effect.fail(
            new FactoryService.FactoryCancelRefusedError({ deliveryId: id, status: "done" }),
          ),
      }),
      call: (handlers) => handlers[FACTORY_WS_METHODS.factoryDeliveriesCancel]({ deliveryId }),
      wire: {
        _tag: "FactoryError",
        reason: "refused",
        message: "This delivery is already done, so it cannot be cancelled.",
        deliveryId,
      },
    },
    {
      name: "a merge and mark done of a done delivery",
      handlers: handlersOver({
        closeItemOnMerge: (id) =>
          Effect.fail(
            new FactoryService.FactoryCloseItemOnMergeRefusedError({
              deliveryId: id,
              status: "done",
            }),
          ),
      }),
      call: (handlers) =>
        handlers[FACTORY_WS_METHODS.factoryDeliveriesCloseItemOnMerge]({ deliveryId }),
      wire: {
        _tag: "FactoryError",
        reason: "refused",
        message:
          "This delivery is done or part of a larger one, so merging cannot mark its item done.",
        deliveryId,
      },
    },
    {
      name: "a merge of a delivery with no open pull request waiting",
      handlers: handlersOver({
        merge: (id) =>
          Effect.fail(
            new FactoryService.FactoryMergeRefusedError({ deliveryId: id, status: "running" }),
          ),
      }),
      call: (handlers) => handlers[FACTORY_WS_METHODS.factoryDeliveriesMerge]({ deliveryId }),
      wire: {
        _tag: "FactoryError",
        reason: "refused",
        message:
          "This delivery is running with no open pull request waiting, so Factory cannot merge it now.",
        deliveryId,
      },
    },
    {
      name: "a storage failure",
      handlers: handlersOver({
        cancel: () =>
          Effect.fail(
            new FactoryStoreError({ operation: "deliveries.update", cause: storageCause }),
          ),
      }),
      call: (handlers) => handlers[FACTORY_WS_METHODS.factoryDeliveriesCancel]({ deliveryId }),
      wire: {
        _tag: "FactoryError",
        reason: "unavailable",
        message: "Factory could not read or save its records. Try again.",
      },
    },
    {
      name: "a settings storage failure",
      handlers: handlersOver({}),
      call: (handlers) => handlers[FACTORY_WS_METHODS.factorySettingsGet]({ projectId: alpha }),
      wire: {
        _tag: "FactoryError",
        reason: "unavailable",
        message: "Factory could not read or save its records. Try again.",
      },
    },
    {
      name: "a server that failed to start",
      handlers: handlersOver(
        { start: () => unexpected },
        ServerRuntimeStartup.ServerRuntimeStartup.of({
          ...readyStartup,
          enqueueCommand: () =>
            Effect.fail(
              new ServerRuntimeStartup.ServerRuntimeStartupError({
                mode: "web",
                host: null,
                port: 0,
                cause: storageCause,
              }),
            ),
        }),
      ),
      call: (handlers) =>
        handlers[FACTORY_WS_METHODS.factoryDeliveriesStart]({ itemRef: itemRef("fd-aaaaaa") }),
      wire: {
        _tag: "FactoryError",
        reason: "unavailable",
        message: "The server failed to start, so Factory cannot run deliveries.",
      },
    },
  ];

  it.effect.each(errorCases)("maps $name to the Factory RPC error", ({ handlers, call, wire }) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(call(handlers));
      expect(onTheWire(error)).toStrictEqual(wire);
      // Fixed text only: nothing of the storage failure's cause reaches the client.
      expect(JSON.stringify(onTheWire(error))).not.toMatch(/SQLITE|\/home\/owner/);
    }),
  );

  // A tracker's own words reach Work's errors: Jira's 4xx answers become a WorkForbidden or
  // WorkInvalid detail, and a moved item's not-found names where it went.
  const trackerText = "Tracker-provided diagnostic text about /secret/project";
  /** Stands in for a Work error, which only Work's own modules may construct. */
  const workError = (tag: WorkDomainError["_tag"]) =>
    Object.assign(new Error(trackerText), {
      _tag: tag,
      detail: trackerText,
    }) as unknown as WorkDomainError;
  const unreadable = "Work could not read this item right now. Try again.";
  const workCases: ReadonlyArray<{
    readonly tag: WorkDomainError["_tag"];
    readonly reason: FactoryError["reason"];
    readonly message: string;
  }> = [
    {
      tag: "WorkSourceNotFound",
      reason: "not_found",
      message: "The item's Work source does not exist on this environment.",
    },
    { tag: "WorkItemNotFound", reason: "not_found", message: "Work could not find this item." },
    {
      tag: "WorkInvalid",
      reason: "invalid_request",
      message: "The item's Work source refused the request for this item.",
    },
    {
      tag: "WorkUnauthenticated",
      reason: "unavailable",
      message: "The item's Work source refused its credential. Reconnect the source in Work.",
    },
    {
      tag: "WorkForbidden",
      reason: "unavailable",
      message: "The item's Work source does not allow reading this item.",
    },
    {
      tag: "WorkPermissionDenied",
      reason: "unavailable",
      message: "The item's Work source does not allow reading this item.",
    },
    {
      tag: "WorkRateLimited",
      reason: "unavailable",
      message: "The item's Work source is limiting requests. Try again later.",
    },
    { tag: "WorkStale", reason: "unavailable", message: unreadable },
    { tag: "WorkSourceStale", reason: "unavailable", message: unreadable },
    { tag: "WorkConflict", reason: "unavailable", message: unreadable },
    { tag: "WorkUnsupported", reason: "unavailable", message: unreadable },
    { tag: "WorkUnavailable", reason: "unavailable", message: unreadable },
  ];

  it.effect.each(workCases)(
    "gives $tag fixed text, not the tracker's",
    ({ tag, reason, message }) =>
      Effect.gen(function* () {
        const handlers = handlersOver({ start: () => Effect.fail(workError(tag)) });
        const error = yield* Effect.flip(
          handlers[FACTORY_WS_METHODS.factoryDeliveriesStart]({ itemRef: itemRef("fd-aaaaaa") }),
        );
        const wire = onTheWire(error);
        expect(wire).toStrictEqual({ _tag: "FactoryError", reason, message });
        expect(JSON.stringify(wire)).not.toContain("Tracker-provided");
      }),
  );
});

describe("Factory RPC handlers over real stores", () => {
  /** The real service, settings and stores; nothing here launches, reviews or reads Git. */
  const layer = FactoryService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(FactoryWorker.FactoryWorker)({}),
        FactoryChanges.layer,
        Layer.mock(FactoryReview.FactoryReview)({}),
        Layer.mock(FactoryChildren.FactoryChildren)({}),
        Layer.mock(FactoryPlanning.FactoryPlanning)({}),
        Layer.mock(FactoryThreadEffects.FactoryThreadEffects)({ requireRoleModel }),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
        Layer.mock(ProjectStore.ProjectStoreV2)({}),
        Layer.mock(GitVcsDriver.GitVcsDriver)({}),
        // A start reads the item's source and project before it checks the settings.
        Layer.mock(WorkService.WorkService)({
          canonicalRef: (ref) => Effect.succeed(ref),
          resolveSource: () =>
            Effect.succeed({
              stored: { sourceId, projectId: alpha },
            } as unknown as WorkService.ResolvedSource),
        }),
      ),
    ),
    Layer.provideMerge(FactorySettings.layer),
    Layer.provideMerge(Factory.layerPersistence),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );

  const handlers = Effect.gen(function* () {
    const factory = yield* FactoryService.FactoryService;
    const settings = yield* FactorySettings.FactorySettings;
    return wsHandlers({
      factory,
      settings,
      commands,
      mainCheck: noMainCheck,
      buildBehind: noBuildBehind,
      autoStart: idleAutoStart,
      startup: readyStartup,
    });
  });

  /** Stores a queued delivery; the test clock moves a second after each, so none share a time. */
  const store = (id: string, projectId: ProjectId, item: string) =>
    Effect.gen(function* () {
      const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
      yield* deliveries.insert({
        deliveryId: FactoryDeliveryId.make(id),
        projectId,
        itemRef: itemRef(item),
        state: queuedDeliveryState({ branch: `work/${item}`, baseRef: "HEAD" }),
      });
      yield* TestClock.adjust("1 second");
    });

  it.effect("lists every project's deliveries or one project's, newest first", () =>
    Effect.gen(function* () {
      yield* store("delivery-old", alpha, "fd-aaaaaa");
      yield* store("delivery-mid", beta, "fd-bbbbbb");
      yield* store("delivery-new", alpha, "fd-cccccc");
      const rpc = yield* handlers;
      const list = (query: { readonly projectId?: ProjectId }) =>
        rpc[FACTORY_WS_METHODS.factoryDeliveriesList](query).pipe(
          Effect.map(({ deliveries }) =>
            deliveries.map((delivery) => [delivery.deliveryId, delivery.projectId]),
          ),
        );

      expect(yield* list({})).toEqual([
        ["delivery-new", alpha],
        ["delivery-mid", beta],
        ["delivery-old", alpha],
      ]);
      expect(yield* list({ projectId: alpha })).toEqual([
        ["delivery-new", alpha],
        ["delivery-old", alpha],
      ]);
      expect(yield* list({ projectId: beta })).toEqual([["delivery-mid", beta]]);
      expect(yield* list({ projectId: ProjectId.make("project-elsewhere") })).toEqual([]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("lists only deliveries not done or cancelled when asked for active ones", () =>
    Effect.gen(function* () {
      yield* store("delivery-old", alpha, "fd-aaaaaa");
      yield* store("delivery-new", beta, "fd-bbbbbb");
      const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
      const cancelled = {
        ...queuedDeliveryState({ branch: "work/fd-aaaaaa", baseRef: "HEAD" }),
        status: "cancelled" as const,
      };
      yield* deliveries.update(FactoryDeliveryId.make("delivery-old"), cancelled);
      const rpc = yield* handlers;
      const ids = (query: { readonly projectId?: ProjectId; readonly activeOnly?: boolean }) =>
        rpc[FACTORY_WS_METHODS.factoryDeliveriesList](query).pipe(
          Effect.map(({ deliveries }) => deliveries.map(({ deliveryId }) => deliveryId)),
        );

      expect(yield* ids({ activeOnly: true })).toEqual(["delivery-new"]);
      expect(yield* ids({ activeOnly: true, projectId: alpha })).toEqual([]);
      expect(yield* ids({ activeOnly: false })).toEqual(["delivery-new", "delivery-old"]);
      expect(yield* ids({})).toEqual(["delivery-new", "delivery-old"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("answers what ended since a time as summaries, never receipts or reviews", () =>
    Effect.gen(function* () {
      yield* store("delivery-yesterday", alpha, "fd-aaaaaa");
      yield* store("delivery-today", beta, "fd-bbbbbb");
      yield* store("delivery-active", alpha, "fd-cccccc");
      const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
      const done = {
        ...queuedDeliveryState({ branch: "work/fd-aaaaaa", baseRef: "HEAD" }),
        status: "done" as const,
      };
      yield* deliveries.update(FactoryDeliveryId.make("delivery-yesterday"), done);
      yield* TestClock.adjust("1 day");
      yield* deliveries.update(FactoryDeliveryId.make("delivery-today"), done);
      const rpc = yield* handlers;

      const { deliveries: finished } = yield* rpc[FACTORY_WS_METHODS.factoryDeliveriesFinished]({
        endedSince: "1970-01-02T00:00:00.000Z",
      });
      expect(finished.map(({ deliveryId }) => deliveryId)).toEqual(["delivery-today"]);
      expect(Object.keys(finished[0]!).sort()).toEqual(
        ["deliveryId", "endedAt", "itemRef", "projectId", "rounds", "startedAt", "status"].sort(),
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("gets a stored delivery's snapshot and refuses an unknown id as not found", () =>
    Effect.gen(function* () {
      yield* store("delivery-old", alpha, "fd-aaaaaa");
      const rpc = yield* handlers;

      const found = yield* rpc[FACTORY_WS_METHODS.factoryDeliveriesGet]({
        deliveryId: FactoryDeliveryId.make("delivery-old"),
      });
      expect(found).toMatchObject({
        deliveryId: "delivery-old",
        projectId: alpha,
        itemRef: itemRef("fd-aaaaaa"),
        status: "queued",
        branch: "work/fd-aaaaaa",
      });

      const missing = FactoryDeliveryId.make("delivery-missing");
      const error = yield* Effect.flip(
        rpc[FACTORY_WS_METHODS.factoryDeliveriesGet]({ deliveryId: missing }),
      );
      expect(onTheWire(error)).toStrictEqual({
        _tag: "FactoryError",
        reason: "not_found",
        message: "This Factory delivery does not exist.",
        deliveryId: missing,
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("saves settings with their defaults and refuses a start until verify is set", () =>
    Effect.gen(function* () {
      const rpc = yield* handlers;
      const start = rpc[FACTORY_WS_METHODS.factoryDeliveriesStart]({
        itemRef: itemRef("fd-aaaaaa"),
      });
      expect(onTheWire(yield* Effect.flip(start))).toMatchObject({ reason: "not_configured" });

      const saved = yield* rpc[FACTORY_WS_METHODS.factorySettingsSet](
        decodeSettingsSet({
          projectId: alpha,
          settings: { verifyCommand: { executable: "vp", args: ["test"] } },
        }),
      );
      expect(saved).toMatchObject({
        verifyCommand: { executable: "vp", args: ["test"] },
        limits: { maxFixRounds: 2, maxReviewRounds: 2 },
        pipelineId: "standard",
      });
      expect(yield* rpc[FACTORY_WS_METHODS.factorySettingsGet]({ projectId: alpha })).toEqual(
        saved,
      );

      const unknownPipeline = yield* Effect.flip(
        rpc[FACTORY_WS_METHODS.factorySettingsSet]({
          projectId: alpha,
          settings: { ...saved, pipelineId: "express" },
        }),
      );
      expect(onTheWire(unknownPipeline)).toStrictEqual({
        _tag: "FactoryError",
        reason: "invalid_request",
        message: "This server does not have the selected Factory pipeline.",
      });
    }).pipe(Effect.provide(layer)),
  );
});
