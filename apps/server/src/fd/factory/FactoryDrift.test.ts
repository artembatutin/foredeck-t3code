import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { FACTORY_AUTOPILOT_LABEL, type FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectSetupScriptRunner from "../../project/ProjectSetupScriptRunner.ts";
import { type WorkActor, WorkService } from "../work-management/index.ts";
import * as FactoryThreadEffects from "./FactoryThreadEffects.ts";
import * as Factory from "./index.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import {
  authorCommits,
  drainFactory,
  stateOf,
  verifyCommands,
  type World,
  withProject,
} from "./testkit/deliveryHarness.ts";

/**
 * An item a delivery's launch moved to in progress, on the server's real stack, once no delivery
 * of it is active: Factory's queue reads and its boot check move it back to todo with a note, and
 * leave an item whose delivery is still active alone.
 */

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
};

/** Starts the world's autopilot item; its workspace cannot be prepared, so the delivery blocks. */
const blockedDelivery = (world: World) =>
  Effect.gen(function* () {
    const work = yield* WorkService.WorkService;
    yield* work.updateItem(owner, {
      ref: world.itemRef,
      labels: { add: [FACTORY_AUTOPILOT_LABEL], remove: [] },
    });
    const settings = yield* Factory.FactorySettings.FactorySettings;
    const current = yield* settings.get(world.projectId);
    // A setup command makes the launch prepare its workspace before any turn.
    yield* settings.set(world.projectId, { ...current, setupCommand: verifyCommands.passes });
    const factory = yield* Factory.FactoryService.FactoryService;
    const { deliveryId } = yield* factory.start({ itemRef: world.itemRef });
    const threadId = FactoryThreadEffects.launchThreadId(deliveryId, 1);
    world.setupScripts.runForThread = (input) =>
      Effect.fail(
        new ProjectSetupScriptRunner.ProjectSetupScriptOperationError({
          threadId: input.threadId,
          worktreePath: input.worktreePath,
          operation: "openTerminal",
          cause: "The terminal is unavailable.",
        }),
      );
    yield* drainFactory;
    const state = yield* stateOf(deliveryId);
    assert.strictEqual(state.status, "blocked");
    assert.strictEqual(
      yield* itemOf(world).pipe(Effect.map(({ status }) => status)),
      "in_progress",
    );
    const { links } = yield* work.listLinks(owner, { ref: world.itemRef });
    assert.isTrue(links.some((link) => link.threadId === threadId && link.snapshot.autoStarted));
    return deliveryId;
  }).pipe(Effect.orDie);

const itemOf = (world: World) =>
  Effect.flatMap(WorkService.WorkService, (work) =>
    work.getItem(owner, { ref: world.itemRef }),
  ).pipe(Effect.orDie);

const notesOf = (world: World) =>
  itemOf(world).pipe(
    Effect.map(({ comments }) =>
      comments.filter(({ body }) => body.startsWith("Factory moved this item back to To do")),
    ),
  );

const readQueue = (world: World) =>
  Effect.flatMap(Factory.FactoryService.FactoryService, (factory) =>
    factory.queue({ projectId: world.projectId, label: FACTORY_AUTOPILOT_LABEL, limit: 10 }),
  ).pipe(Effect.orDie);

/** Removes the delivery's row, as a database that lost it would, with every row naming it. */
const removeDelivery = (deliveryId: FactoryDeliveryId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = OFF`;
    yield* sql`DELETE FROM fd_factory_deliveries WHERE delivery_id = ${deliveryId}`;
    yield* sql`PRAGMA foreign_keys = ON`;
    const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
    assert.isTrue(Option.isNone(yield* store.get(deliveryId)));
  }).pipe(Effect.orDie);

describe("an item left in progress by a delivery that is gone", () => {
  it.live("goes back to todo on the next queue read once its blocked delivery is removed", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const deliveryId = yield* blockedDelivery(world);
          yield* removeDelivery(deliveryId);

          const queue = yield* readQueue(world);
          const item = yield* itemOf(world);
          assert.strictEqual(item.status, "todo");
          const notes = yield* notesOf(world);
          assert.lengthOf(notes, 1);
          assert.include(notes[0]?.body, `Factory delivery ${deliveryId} set it In progress`);
          // The same read lists it again, with the dead delivery's thread still open beside it.
          assert.deepStrictEqual(
            [...queue.queue, ...queue.notStarting.map(({ item }) => item)].map(
              ({ ref }) => ref.itemId,
            ),
            [world.itemRef.itemId],
          );
        }),
      { autoStart: true },
    ).pipe(Effect.orDie),
  );

  it.live("goes back to todo at boot when its delivery ended without undoing the start", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const deliveryId = yield* blockedDelivery(world);
          // Cancelled with nothing after it, as a crash between storing a cancel and its undo.
          const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
          const state = yield* stateOf(deliveryId);
          yield* store.update(deliveryId, { ...state, status: "cancelled" }).pipe(Effect.orDie);

          const factory = yield* Factory.FactoryService.FactoryService;
          yield* factory.repairDrift(world.projectId);
          assert.strictEqual((yield* itemOf(world)).status, "todo");
          assert.lengthOf(yield* notesOf(world), 1);
          // Repaired once: a later read finds nothing to move and writes no second note.
          yield* factory.repairDrift(world.projectId);
          assert.lengthOf(yield* notesOf(world), 1);
        }),
      { autoStart: true },
    ).pipe(Effect.orDie),
  );

  it.live("goes back to todo when the ended delivery linked later threads too", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const work = yield* WorkService.WorkService;
          yield* work
            .updateItem(owner, {
              ref: world.itemRef,
              labels: { add: [FACTORY_AUTOPILOT_LABEL], remove: [] },
            })
            .pipe(Effect.orDie);
          const author = yield* world.start;
          yield* authorCommits(author.worktreePath, "feat: add the export button");
          yield* world.endRun(author.runId, "completed");
          const state = yield* stateOf(author.deliveryId);
          assert.strictEqual(state.awaiting?.type, "run", "The reviewer is not running.");
          const { links } = yield* work.listLinks(owner, { ref: world.itemRef }).pipe(Effect.orDie);
          assert.isAbove(links.length, 1);
          // Cancelled with nothing after it, as a crash between storing a cancel and its undo.
          const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
          yield* store
            .update(author.deliveryId, { ...state, status: "cancelled" })
            .pipe(Effect.orDie);

          yield* readQueue(world);
          assert.strictEqual((yield* itemOf(world)).status, "todo");
          assert.lengthOf(yield* notesOf(world), 1);
        }),
      { autoStart: true },
    ).pipe(Effect.orDie),
  );

  it.live("stays in progress while its delivery is still active", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const deliveryId = yield* blockedDelivery(world);

          yield* readQueue(world);
          const factory = yield* Factory.FactoryService.FactoryService;
          yield* factory.repairDrift(world.projectId);
          assert.strictEqual((yield* itemOf(world)).status, "in_progress");
          assert.deepStrictEqual(yield* notesOf(world), []);
          assert.strictEqual((yield* stateOf(deliveryId)).status, "blocked");
        }),
      { autoStart: true },
    ).pipe(Effect.orDie),
  );

  it.live("stays in progress when the owner moved it there by hand", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const work = yield* WorkService.WorkService;
          yield* work
            .updateItem(owner, {
              ref: world.itemRef,
              labels: { add: [FACTORY_AUTOPILOT_LABEL], remove: [] },
            })
            .pipe(Effect.orDie);
          yield* work
            .setStatus(owner, { ref: world.itemRef, status: "in_progress" })
            .pipe(Effect.orDie);

          yield* readQueue(world);
          assert.strictEqual((yield* itemOf(world)).status, "in_progress");
          assert.deepStrictEqual(yield* notesOf(world), []);
        }),
      { autoStart: true },
    ).pipe(Effect.orDie),
  );
});
