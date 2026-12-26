/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { FactoryService, FactorySettings, FactoryThreadEffects } from "../factory/index.ts";
import { WorkService } from "../work-management/index.ts";
import * as FactoryBackend from "./FactoryBackend.ts";

const projectId = ProjectId.make("project-alpha");
const modelMissing = new FactoryThreadEffects.FactoryModelMissingError({
  projectId,
  role: "author",
});

const item = {
  sourceId: WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20"),
  itemId: WorkItemId.make("fd-aaaaaa"),
};

/** What the port finds: whether a result of the item waits, and whether the id has a delivery. */
const makeLayer = (found: { held: boolean; stored: boolean; starts: number }) =>
  Layer.mergeAll(
    Layer.mock(FactoryService.FactoryService)({
      start: () =>
        Effect.suspend(() => {
          found.starts += 1;
          return Effect.fail(modelMissing);
        }),
      get: () => Effect.sync(() => (found.stored ? Option.some({} as never) : Option.none())),
      previewReviewedExecution: () => Effect.fail(modelMissing),
    }),
    Layer.mock(FactorySettings.FactorySettings)({}),
    Layer.mock(WorkService.WorkService)({
      getItem: () =>
        Effect.sync(
          () =>
            ({
              status: "todo",
              ...(found.held ? { held: { outcome: "finished" } } : {}),
            }) as never,
        ),
    }),
  );

// A refusal retires the assignment with its reason; anything else is retried as an unknown outcome.
it.effect("refuses a start and a review of a project with no model, naming the model", () =>
  Effect.gen(function* () {
    const factory = yield* FactoryBackend.make;
    const review = yield* FactoryBackend.makeReview;

    const start = yield* Effect.flip(
      factory.start({
        deliveryId: "delivery-1",
        item,
        kind: "single",
        runtimeModeCeiling: "approval-required",
      }),
    );
    const preview = yield* Effect.flip(
      review.preview({ projectId, runtimeCeiling: "approval-required" }),
    );

    for (const refused of [start, preview]) {
      assert.strictEqual(refused._tag, "HandoffFactoryRefused");
      assert.include(refused.message, "model");
    }
  }).pipe(Effect.provide(makeLayer({ held: false, stored: false, starts: 0 }))),
);

it.effect(
  "refuses to deliver a held item by itself, and lets its owner's reviewed start through",
  () => {
    const found = { held: true, stored: false, starts: 0 };
    return Effect.gen(function* () {
      const factory = yield* FactoryBackend.make;
      const start = (reviewedExecution?: unknown) =>
        Effect.flip(
          factory.start({
            deliveryId: "delivery-1",
            item,
            kind: "single",
            runtimeModeCeiling: "approval-required",
            ...(reviewedExecution === undefined ? {} : { reviewedExecution }),
          }),
        );

      // Nobody reviewed it and a result waits on the owner: refused before Factory is asked.
      const refused = yield* start();
      assert.strictEqual(refused._tag, "HandoffFactoryRefused");
      assert.include(refused.message, "waits on the owner");
      assert.strictEqual(found.starts, 0);

      // The owner's own reviewed start is their answer, and a delivery the id already names is a
      // repeat of a start that was allowed: both reach Factory.
      yield* start({});
      found.stored = true;
      yield* start();
      assert.strictEqual(found.starts, 2);
    }).pipe(Effect.provide(makeLayer(found)));
  },
);

it.effect(
  "follows a blocked delivery with its reason's code, and its awaited child with its own",
  () => {
    const delivery = (deliveryId: string, state: Record<string, unknown>) => ({
      deliveryId,
      projectId,
      itemRef: item,
      state: {
        kind: "single",
        stage: "verify",
        children: [],
        awaiting: null,
        pullRequest: null,
        threads: {},
        admissionWait: null,
        block: null,
        ...state,
      },
    });
    const deliveries = new Map<string, ReturnType<typeof delivery>>([
      ["blocked", delivery("blocked", { status: "blocked", block: { reason: "watch_ended" } })],
      [
        "parent",
        delivery("parent", {
          kind: "parent",
          status: "running",
          children: ["child"],
          awaiting: { type: "child", deliveryId: "child" },
        }),
      ],
      ["child", delivery("child", { status: "blocked", block: { reason: "verify_failed" } })],
    ]);
    return Effect.gen(function* () {
      const factory = yield* FactoryBackend.make;
      const blocked = Option.getOrThrow(yield* factory.follow("blocked"));
      assert.deepInclude(blocked, {
        reason: "The pull request's watch ended, so Factory no longer follows its feedback.",
        blockReason: "watch_ended",
      });
      const parent = Option.getOrThrow(yield* factory.follow("parent"));
      assert.isUndefined(parent.blockReason);
      assert.deepInclude(parent.child, {
        reason: "Verify failed with no fix round left.",
        blockReason: "verify_failed",
      });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(FactoryService.FactoryService)({
            get: (id) => Effect.succeed(Option.fromNullishOr(deliveries.get(id)) as never),
            refusedTurnActions: () => Effect.succeed([]),
          }),
          Layer.mock(FactorySettings.FactorySettings)({}),
          Layer.mock(WorkService.WorkService)({}),
        ),
      ),
    );
  },
);

it.effect(
  "reads an item's newest delivery, whoever started it, and none for an item without",
  () => {
    const listed = (deliveryId: string, status: string, stage: string | null) => ({
      deliveryId,
      state: { status, stage },
    });
    const deliveries = new Map([
      // Newest first, as Factory lists an item's deliveries.
      [item.itemId, [listed("newer", "cancelled", "pr"), listed("older", "done", "integrate")]],
    ]);
    return Effect.gen(function* () {
      const factory = yield* FactoryBackend.make;
      assert.deepStrictEqual(
        yield* factory.latestOf(item),
        Option.some({ deliveryId: "newer", status: "cancelled", stage: "pr" }),
      );
      const other = { ...item, itemId: WorkItemId.make("fd-bbbbbb") };
      assert.isTrue(Option.isNone(yield* factory.latestOf(other)));
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(FactoryService.FactoryService)({
            listByItem: (itemRef) =>
              Effect.succeed({
                itemRef,
                deliveries: (deliveries.get(itemRef.itemId) ?? []) as never,
              }),
          }),
          Layer.mock(FactorySettings.FactorySettings)({}),
          Layer.mock(WorkService.WorkService)({}),
        ),
      ),
    );
  },
);

it.effect("reads the project's intake and what holds its next start", () =>
  Effect.gen(function* () {
    const overview = { intake: "automatic" as const, holding: Option.none<{ type: string }>() };
    const factory = yield* FactoryBackend.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(FactoryService.FactoryService)({
            projectOverview: () =>
              Effect.sync(
                () =>
                  ({
                    settings: { intake: overview.intake },
                    holding: overview.holding,
                  }) as never,
              ),
          }),
          Layer.mock(FactorySettings.FactorySettings)({}),
          Layer.mock(WorkService.WorkService)({}),
        ),
      ),
    );
    assert.deepStrictEqual(yield* factory.intake(projectId), { intake: "automatic", hold: null });
    overview.holding = Option.some({ type: "at_limit" });
    assert.deepStrictEqual(yield* factory.intake(projectId), {
      intake: "automatic",
      hold: "at_limit",
    });
  }),
);
