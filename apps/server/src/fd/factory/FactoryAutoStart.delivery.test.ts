import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  FACTORY_AUTOPILOT_LABEL,
  FACTORY_NEEDS_OWNER_LABEL,
  type FactoryDeliveryId,
  type FactoryNextAttempt,
  type FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import { type WorkItemRef, WorkItemId } from "@t3tools/contracts/fd/work-management";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { type WorkActor, WorkService } from "../work-management/index.ts";
import * as FactoryStartSignals from "./FactoryStartSignals.ts";
import * as Factory from "./index.ts";
import {
  drainFactory,
  fakePullRequest,
  git,
  stateOf,
  verifyCommands,
  type World,
  withProject,
} from "./testkit/deliveryHarness.ts";
import { linkOf, openSingle, syncPullRequest } from "./testkit/followThrough.ts";

/**
 * Factory starting a project's next Ready item by itself, on the server's real stack. The
 * harness's own item is the first delivery and carries no label; the items written here wait.
 * Each world allows one delivery at once, so turning the setting on while the first runs starts
 * nothing yet.
 */

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
};

const identity = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];

interface Waiting {
  readonly id: string;
  readonly labels?: string;
  readonly priority?: "high" | "low";
}

/** Writes a Ready task file into the harness's source, commits it and drops Work's caches. */
const writeWaiting = (world: World, task: Waiting) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const text = [
      "---",
      `id: ${task.id}`,
      `title: Waiting ${task.id}`,
      "status: todo",
      ...(task.labels === undefined ? [] : [`labels: ${task.labels}`]),
      ...(task.priority === undefined ? [] : [`priority: ${task.priority}`]),
      "---",
      "",
    ].join("\n");
    yield* fileSystem.writeFileString(path.join(world.root, "tasks", `${task.id}.md`), text);
    yield* git(world.root, ["add", "-A"]);
    yield* git(world.root, [...identity, "commit", "--no-verify", "-m", "docs: add tasks"]);
    yield* Effect.flatMap(WorkService.WorkService, (work) => work.refresh(owner, {}));
    const ref: WorkItemRef = {
      sourceId: world.itemRef.sourceId,
      itemId: WorkItemId.make(task.id),
    };
    return ref;
  }).pipe(Effect.orDie);

const autopilot = { id: "fd-a00001", labels: FACTORY_AUTOPILOT_LABEL } as const;

/** Changes the project's settings through the service, as a save from Settings does. */
const editSettings = (
  world: World,
  edit: (current: FactoryProjectSettings) => FactoryProjectSettings,
) =>
  Effect.gen(function* () {
    const settings = yield* Factory.FactorySettings.FactorySettings;
    yield* settings.set(world.projectId, edit(yield* settings.get(world.projectId)));
    yield* drainFactory;
  }).pipe(Effect.orDie);

const oneAtOnce = (current: FactoryProjectSettings): FactoryProjectSettings => ({
  ...current,
  limits: { ...current.limits, maxActiveDeliveries: 1 },
});

const startAutomatically = (current: FactoryProjectSettings): FactoryProjectSettings => ({
  ...current,
  pipeline: { ...current.pipeline, start: "automatic" },
});

const mainCheck = (passes: boolean) => (current: FactoryProjectSettings) => ({
  ...current,
  mainCheckCommand: {
    executable: process.execPath,
    args: ["-e", passes ? `console.log("main is green")` : `process.exit(1)`],
  },
});

/**
 * A main check command that passes once `flag` exists, so main can be fixed without saving a
 * different command, which would forget the last result.
 */
const mainCheckPassingOnFlag = (flag: string) => (current: FactoryProjectSettings) => ({
  ...current,
  mainCheckCommand: {
    executable: process.execPath,
    args: ["-e", `process.exit(require("fs").existsSync(${JSON.stringify(flag)}) ? 0 : 1)`],
  },
});

/** The item's deliveries, newest first. */
const deliveriesOf = (world: World, ref: WorkItemRef) =>
  Effect.flatMap(Factory.FactoryService.FactoryService, (factory) =>
    factory.list({ projectId: world.projectId }),
  ).pipe(
    Effect.map((all) =>
      all.filter(
        ({ itemRef }) => itemRef.sourceId === ref.sourceId && itemRef.itemId === ref.itemId,
      ),
    ),
    Effect.orDie,
  );

/** The one delivery of the item, started and its author's turn running. */
const startedOne = (world: World, ref: WorkItemRef) =>
  Effect.gen(function* () {
    const found = yield* deliveriesOf(world, ref);
    assert.lengthOf(found, 1, "the waiting item was not started");
    const [only] = found;
    if (only === undefined) return assert.fail("no delivery");
    return yield* world.launched(only.deliveryId);
  });

/** The first delivery's merged pull request synced, closing it out done. */
const mergeFirst = (first: {
  readonly deliveryId: FactoryDeliveryId;
  readonly threadId: ThreadId;
}) =>
  Effect.gen(function* () {
    const link = yield* linkOf(first.threadId, fakePullRequest.number);
    yield* syncPullRequest(first.threadId, link, "merged");
    assert.strictEqual((yield* stateOf(first.deliveryId)).status, "done");
  });

/**
 * The fix item the failed main check wrote, started by itself while the check holds every other
 * item; then the owner closes it and cancels its delivery, so only the waiting item is left.
 */
const fixStartedThenClosed = (world: World, waiting: WorkItemRef) =>
  Effect.gen(function* () {
    yield* drainFactory;
    const settings = yield* Factory.FactorySettings.FactorySettings;
    const failed = Option.getOrThrow(yield* settings.mainCheck(world.projectId).pipe(Effect.orDie));
    assert.isFalse(failed.passed);
    const fixItem = failed.fixItem;
    if (fixItem === undefined) return assert.fail("the failed check wrote no fix item");
    const fixing = yield* startedOne(world, fixItem);
    assert.deepStrictEqual(yield* deliveriesOf(world, waiting), []);
    const work = yield* WorkService.WorkService;
    yield* work.setStatus(owner, { ref: fixItem, status: "done" }).pipe(Effect.orDie);
    const factory = yield* Factory.FactoryService.FactoryService;
    yield* factory.cancel(fixing.deliveryId).pipe(Effect.orDie);
    yield* drainFactory;
    assert.deepStrictEqual(yield* deliveriesOf(world, waiting), []);
  });

/**
 * Before the first run of the project's main check command, makes an automatic start attempt for
 * the project, as Work's debounced signal does, and records what it left: the waiting item's
 * deliveries and the attempt's answer.
 */
const attemptDuringMainCheck = (world: World, waiting: WorkItemRef) =>
  Effect.gen(function* () {
    const settings = yield* Factory.FactorySettings.FactorySettings;
    const { mainCheckCommand } = yield* settings.get(world.projectId).pipe(Effect.orDie);
    if (mainCheckCommand === null) return assert.fail("no main check command");
    const signals = yield* FactoryStartSignals.FactoryStartSignals;
    const autoStart = yield* Factory.FactoryAutoStart.FactoryAutoStart;
    const factory = yield* Factory.FactoryService.FactoryService;
    const seen: {
      ran: boolean;
      deliveries: ReadonlyArray<{ readonly deliveryId: FactoryDeliveryId }>;
      attempt: FactoryNextAttempt | undefined;
    } = { ran: false, deliveries: [], attempt: undefined };
    world.processes.around = (input, run) =>
      input.command === mainCheckCommand.executable &&
      JSON.stringify(input.args) === JSON.stringify(mainCheckCommand.args) &&
      !seen.ran
        ? Effect.gen(function* () {
            seen.ran = true;
            yield* signals.signal(world.projectId);
            yield* signals.drain;
            const all = yield* factory.list({ projectId: world.projectId }).pipe(Effect.orDie);
            seen.deliveries = all.filter(
              ({ itemRef }) =>
                itemRef.sourceId === waiting.sourceId && itemRef.itemId === waiting.itemId,
            );
            seen.attempt = Option.getOrUndefined(yield* autoStart.status(world.projectId))?.attempt;
            return yield* run(input);
          })
        : run(input);
    return seen;
  });

describe("FactoryAutoStart on a delivery's events", () => {
  it.live("starts nothing when a delivery closes out done with the setting off", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* editSettings(world, oneAtOnce);
        const first = yield* openSingle(world);
        const waiting = yield* writeWaiting(world, autopilot);
        yield* mergeFirst(first);
        assert.deepStrictEqual(yield* deliveriesOf(world, waiting), []);
      }),
    ),
  );

  it.live("starts the autopilot item, not an unlabeled one, once a delivery is done", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* editSettings(world, oneAtOnce);
        const first = yield* openSingle(world);
        // The unlabeled one would be picked first by its priority.
        const labeled = yield* writeWaiting(world, autopilot);
        const unlabeled = yield* writeWaiting(world, { id: "fd-a00002", priority: "high" });
        yield* editSettings(world, startAutomatically);
        // At the limit while the first is open.
        assert.deepStrictEqual(yield* deliveriesOf(world, labeled), []);

        yield* mergeFirst(first);
        yield* startedOne(world, labeled);
        assert.deepStrictEqual(yield* deliveriesOf(world, unlabeled), []);
      }),
    ),
  );

  it.live("starts no autopilot item that needs its owner, and starts it once the label goes", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* editSettings(world, oneAtOnce);
        const first = yield* openSingle(world);
        const waiting = yield* writeWaiting(world, {
          id: "fd-a00003",
          labels: `${FACTORY_AUTOPILOT_LABEL}, ${FACTORY_NEEDS_OWNER_LABEL}`,
        });
        yield* editSettings(world, startAutomatically);

        yield* mergeFirst(first);
        yield* drainFactory;
        assert.deepStrictEqual(yield* deliveriesOf(world, waiting), []);
        const autoStart = yield* Factory.FactoryAutoStart.FactoryAutoStart;
        const attempt = Option.getOrUndefined(yield* autoStart.status(world.projectId))?.attempt;
        assert.deepStrictEqual(attempt, { type: "nothing_ready", incomplete: false });

        const work = yield* WorkService.WorkService;
        yield* work
          .updateItem(owner, {
            ref: waiting,
            labels: { add: [], remove: [FACTORY_NEEDS_OWNER_LABEL] },
          })
          .pipe(Effect.orDie);
        // Work's change makes the next check once Work is quiet; signal that check here.
        const signals = yield* FactoryStartSignals.FactoryStartSignals;
        yield* signals.signal(world.projectId);
        yield* drainFactory;
        yield* startedOne(world, waiting);
      }),
    ),
  );

  it.live("waits for a passing main check after a merge, and starts nothing on a failing one", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const flag = path.join(
          yield* fileSystem.makeTempDirectoryScoped().pipe(Effect.orDie),
          "main-fixed",
        );
        yield* editSettings(world, (current) => mainCheckPassingOnFlag(flag)(oneAtOnce(current)));
        const first = yield* openSingle(world);
        const waiting = yield* writeWaiting(world, autopilot);
        yield* editSettings(world, startAutomatically);

        // Done, main is checked and fails: the next start holds for all but the fix item.
        yield* mergeFirst(first);
        yield* fixStartedThenClosed(world, waiting);

        // Check main now, fixed: its passing result starts the item.
        yield* fileSystem.writeFileString(flag, "").pipe(Effect.orDie);
        yield* drainFactory;
        assert.deepStrictEqual(yield* deliveriesOf(world, waiting), []);
        const checks = yield* Factory.FactoryMainCheck.FactoryMainCheck;
        yield* checks.run(world.projectId).pipe(Effect.orDie);
        yield* drainFactory;
        yield* startedOne(world, waiting);
      }).pipe(Effect.scoped),
    ),
  );

  it.live("starts the held item with no check run when a different main check is saved", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* editSettings(world, (current) => mainCheck(false)(oneAtOnce(current)));
        const first = yield* openSingle(world);
        const waiting = yield* writeWaiting(world, autopilot);
        yield* editSettings(world, startAutomatically);
        yield* mergeFirst(first);
        yield* fixStartedThenClosed(world, waiting);
        const settings = yield* Factory.FactorySettings.FactorySettings;

        const changed = mainCheck(true)(yield* settings.get(world.projectId).pipe(Effect.orDie));
        let runs = 0;
        world.processes.around = (input, run) => {
          if (
            input.command === changed.mainCheckCommand.executable &&
            JSON.stringify(input.args) === JSON.stringify(changed.mainCheckCommand.args)
          ) {
            runs += 1;
          }
          return run(input);
        };
        yield* editSettings(world, () => changed);
        yield* startedOne(world, waiting);
        assert.strictEqual(runs, 0);
        assert.isTrue(Option.isNone(yield* settings.mainCheck(world.projectId).pipe(Effect.orDie)));
      }),
    ),
  );

  it.live(
    "starts Check main now at once, shows it running, and runs it once when asked twice",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          yield* editSettings(world, mainCheck(true));
          const settings = yield* Factory.FactorySettings.FactorySettings;
          const { mainCheckCommand } = yield* settings.get(world.projectId).pipe(Effect.orDie);
          if (mainCheckCommand === null) return assert.fail("no main check command");
          const held = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          let runs = 0;
          world.processes.around = (input, run) =>
            input.command === mainCheckCommand.executable &&
            JSON.stringify(input.args) === JSON.stringify(mainCheckCommand.args)
              ? Effect.sync(() => {
                  runs += 1;
                }).pipe(
                  Effect.andThen(Deferred.succeed(held, undefined)),
                  Effect.andThen(Deferred.await(release)),
                  Effect.andThen(run(input)),
                )
              : run(input);
          const checks = yield* Factory.FactoryMainCheck.FactoryMainCheck;
          assert.isTrue(Option.isNone(yield* checks.pending(world.projectId)));

          // It returns before the held command could end.
          yield* checks.start(world.projectId).pipe(Effect.orDie);
          yield* Deferred.await(held);
          const running = Option.getOrUndefined(yield* checks.pending(world.projectId));
          assert.isString(running?.commit);
          assert.isString(running?.startedAt);
          assert.isTrue(
            Option.isNone(yield* settings.mainCheck(world.projectId).pipe(Effect.orDie)),
          );

          // A second start while the first runs starts nothing.
          yield* checks.start(world.projectId).pipe(Effect.orDie);
          assert.deepStrictEqual(
            Option.getOrUndefined(yield* checks.pending(world.projectId)),
            running,
          );

          yield* Deferred.succeed(release, undefined);
          yield* checks.changes.pipe(
            Stream.mapEffect(() => checks.pending(world.projectId)),
            Stream.filter(Option.isNone),
            Stream.runHead,
          );
          yield* drainFactory;
          assert.strictEqual(runs, 1);
          assert.isTrue(Option.isNone(yield* checks.pending(world.projectId)));
          const recorded = Option.getOrUndefined(
            yield* settings.mainCheck(world.projectId).pipe(Effect.orDie),
          );
          assert.isTrue(recorded?.passed);
          assert.strictEqual(recorded?.commit, running?.commit);
        }),
      ),
  );

  it.live("starts nothing on Check main now when neither command is set", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* editSettings(world, (current) => ({ ...current, verifyCommand: null }));
        const checks = yield* Factory.FactoryMainCheck.FactoryMainCheck;
        yield* checks.start(world.projectId).pipe(Effect.orDie);
        assert.isTrue(Option.isNone(yield* checks.pending(world.projectId)));
        yield* drainFactory;
        const settings = yield* Factory.FactorySettings.FactorySettings;
        assert.isTrue(Option.isNone(yield* settings.mainCheck(world.projectId).pipe(Effect.orDie)));
      }),
    ),
  );

  it.live("starts nothing while the main check after a merge runs, and nothing once it fails", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* editSettings(world, (current) => mainCheck(false)(oneAtOnce(current)));
        const first = yield* openSingle(world);
        const waiting = yield* writeWaiting(world, autopilot);
        yield* editSettings(world, startAutomatically);
        const seen = yield* attemptDuringMainCheck(world, waiting);

        yield* mergeFirst(first);
        yield* drainFactory;
        assert.isTrue(seen.ran);
        assert.deepStrictEqual(seen.deliveries, []);
        assert.strictEqual(seen.attempt?.type, "main_checking");
        assert.isString(seen.attempt?.type === "main_checking" ? seen.attempt.commit : undefined);
        assert.deepStrictEqual(yield* deliveriesOf(world, waiting), []);
      }),
    ),
  );

  it.live(
    "starts nothing while the main check after a merge runs, then starts once it passed",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          yield* editSettings(world, (current) => mainCheck(true)(oneAtOnce(current)));
          const first = yield* openSingle(world);
          const waiting = yield* writeWaiting(world, autopilot);
          yield* editSettings(world, startAutomatically);
          const seen = yield* attemptDuringMainCheck(world, waiting);

          yield* mergeFirst(first);
          assert.isTrue(seen.ran);
          assert.deepStrictEqual(seen.deliveries, []);
          assert.strictEqual(seen.attempt?.type, "main_checking");
          // The check's own end signals the start, its mark already gone.
          yield* drainFactory;
          yield* startedOne(world, waiting);
        }),
      ),
  );

  it.live("starts the waiting item after a merge on a commit main already passed", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* editSettings(world, (current) => mainCheck(true)(oneAtOnce(current)));
        const first = yield* openSingle(world);
        const waiting = yield* writeWaiting(world, autopilot);
        yield* editSettings(world, startAutomatically);

        // Check main now passes on the tip while the first delivery fills the one place.
        const checks = yield* Factory.FactoryMainCheck.FactoryMainCheck;
        yield* checks.run(world.projectId).pipe(Effect.orDie);
        yield* drainFactory;
        assert.deepStrictEqual(yield* deliveriesOf(world, waiting), []);
        const settings = yield* Factory.FactorySettings.FactorySettings;
        const passed = yield* settings.mainCheck(world.projectId).pipe(Effect.orDie);
        assert.isTrue(passed._tag === "Some" && passed.value.passed);

        // The merge leaves the tip where it was: the queued check is skipped and still starts it.
        yield* mergeFirst(first);
        yield* drainFactory;
        yield* startedOne(world, waiting);
        assert.deepStrictEqual(
          yield* settings.mainCheck(world.projectId).pipe(Effect.orDie),
          passed,
        );
      }),
    ),
  );

  it.live("starts the next item once the open delivery is cancelled", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* editSettings(world, oneAtOnce);
        const first = yield* world.start;
        const waiting = yield* writeWaiting(world, autopilot);
        yield* editSettings(world, startAutomatically);
        assert.deepStrictEqual(yield* deliveriesOf(world, waiting), []);

        const factory = yield* Factory.FactoryService.FactoryService;
        yield* factory.cancel(first.deliveryId).pipe(Effect.orDie);
        yield* drainFactory;
        yield* startedOne(world, waiting);
        // The cancelled item waits on its owner and is not started again.
        assert.lengthOf(yield* deliveriesOf(world, world.itemRef), 1);
      }),
    ),
  );

  it.live(
    "starts a cancelled item again once queued again and a place is free, with no Deliver",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const first = yield* writeWaiting(world, { ...autopilot, priority: "high" });
          const second = yield* writeWaiting(world, {
            id: "fd-a00002",
            labels: FACTORY_AUTOPILOT_LABEL,
          });
          yield* editSettings(world, (current) => startAutomatically(oneAtOnce(current)));
          const cancelled = yield* startedOne(world, first);

          // Cancelled in its author stage: its run stops and the second takes the place.
          const factory = yield* Factory.FactoryService.FactoryService;
          yield* factory.cancel(cancelled.deliveryId).pipe(Effect.orDie);
          yield* drainFactory;
          yield* world.endRun(cancelled.runId, "cancelled");
          yield* drainFactory;
          const running = yield* startedOne(world, second);

          // Queue releases the held result while the second still runs.
          const work = yield* WorkService.WorkService;
          yield* work.dismissResult(owner, { ref: first }).pipe(Effect.orDie);
          yield* drainFactory;
          assert.lengthOf(yield* deliveriesOf(world, first), 1);

          // The second blocks, freeing the place: the first starts again by itself.
          yield* world.endRun(running.runId, "failed");
          assert.strictEqual((yield* stateOf(running.deliveryId)).status, "blocked");
          yield* drainFactory;
          const [again] = yield* deliveriesOf(world, first);
          if (again === undefined) return assert.fail("no delivery");
          assert.notStrictEqual(again.deliveryId, cancelled.deliveryId);
          yield* world.launched(again.deliveryId);
        }),
      ),
  );

  it.live("starts the next item when a delivery blocks, and goes on with both once resumed", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const first = yield* writeWaiting(world, { ...autopilot, priority: "high" });
        const second = yield* writeWaiting(world, {
          id: "fd-a00002",
          labels: FACTORY_AUTOPILOT_LABEL,
        });
        yield* editSettings(world, (current) => startAutomatically(oneAtOnce(current)));
        const blocking = yield* startedOne(world, first);
        assert.deepStrictEqual(yield* deliveriesOf(world, second), []);

        // The block alone starts the second: no save, merge or Work change follows it.
        yield* world.endRun(blocking.runId, "failed");
        assert.strictEqual((yield* stateOf(blocking.deliveryId)).status, "blocked");
        yield* drainFactory;
        yield* startedOne(world, second);

        // Resumed past the limit while the second runs: nothing waits for a place.
        const factory = yield* Factory.FactoryService.FactoryService;
        yield* factory.resume(blocking.deliveryId).pipe(Effect.orDie);
        const resumed = yield* world.launched(blocking.deliveryId);
        assert.notStrictEqual(resumed.runId, blocking.runId);
        assert.lengthOf(yield* deliveriesOf(world, first), 1);

        // Two count against the one place, so a third Ready item waits.
        const third = yield* writeWaiting(world, {
          id: "fd-a00003",
          labels: FACTORY_AUTOPILOT_LABEL,
        });
        const signals = yield* FactoryStartSignals.FactoryStartSignals;
        yield* signals.signal(world.projectId);
        yield* drainFactory;
        assert.deepStrictEqual(yield* deliveriesOf(world, third), []);
        const autoStart = yield* Factory.FactoryAutoStart.FactoryAutoStart;
        assert.deepStrictEqual(
          Option.getOrUndefined(yield* autoStart.status(world.projectId))?.attempt,
          { type: "at_limit", active: 2, limit: 1 },
        );
      }),
    ),
  );

  it.live("starts a waiting Ready item when the setting is saved on", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const waiting = yield* writeWaiting(world, autopilot);
        yield* editSettings(world, oneAtOnce);
        assert.deepStrictEqual(yield* deliveriesOf(world, waiting), []);
        yield* editSettings(world, startAutomatically);
        yield* startedOne(world, waiting);
      }),
    ),
  );

  it.live("keeps the close-out and the worker healthy when the start is refused", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* editSettings(world, oneAtOnce);
        const first = yield* openSingle(world);
        const waiting = yield* writeWaiting(world, autopilot);
        // Without a verify command every start is refused; the save itself still stands.
        yield* editSettings(world, (current) => ({
          ...startAutomatically(current),
          verifyCommand: null,
        }));
        const settings = yield* Factory.FactorySettings.FactorySettings;
        assert.strictEqual(
          (yield* settings.get(world.projectId).pipe(Effect.orDie)).pipeline.start,
          "automatic",
        );

        yield* mergeFirst(first);
        assert.deepStrictEqual(yield* deliveriesOf(world, waiting), []);

        // The worker goes on: with a verify command again, the next save starts the item.
        yield* editSettings(world, (current) => ({
          ...current,
          verifyCommand: verifyCommands.passes,
        }));
        yield* startedOne(world, waiting);
      }),
    ),
  );
});
