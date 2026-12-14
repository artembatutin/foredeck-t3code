// @effect-diagnostics nodeBuiltinImport:off - Fixtures are SQLite files written with the same driver the script reads them with.
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vite-plus/test";

import { countRunningDeliveries, FactoryStateReadError, waitForIdle } from "./factoryIdle.ts";

const capture = () => {
  const printed: Array<string> = [];
  const errors: Array<string> = [];
  const console = {
    ...globalThis.console,
    log: (...args: ReadonlyArray<unknown>) => {
      printed.push(args.join(" "));
    },
    error: (...args: ReadonlyArray<unknown>) => {
      errors.push(args.join(" "));
    },
  } satisfies Console.Console;
  return { printed, errors, console };
};

// Each check takes the next count; the last one repeats.
const counts = (values: ReadonlyArray<number>) => {
  let checks = 0;
  return {
    running: Effect.sync(() => values[Math.min(checks++, values.length - 1)] ?? 0),
    checks: () => checks,
  };
};

// Each check fails with the next error until they run out, then counts `after`.
const failing = (errors: ReadonlyArray<string>, after: number) => {
  let checks = 0;
  return {
    running: Effect.suspend(() => {
      const error = errors[checks++];
      return error === undefined
        ? Effect.succeed(after)
        : Effect.fail(new FactoryStateReadError({ cause: new Error(error) }));
    }),
    checks: () => checks,
  };
};

describe("waitForIdle", () => {
  it.effect("counts a failed read as still running and goes on to the next check", () =>
    Effect.gen(function* () {
      const { printed, errors, console } = capture();
      const source = failing(["database disk image is malformed", "torn"], 0);
      const fiber = yield* waitForIdle({
        running: source.running,
        limit: "30 minutes",
        interval: "15 seconds",
      }).pipe(Effect.provideService(Console.Console, console), Effect.forkChild);

      yield* TestClock.adjust("15 seconds");
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("15 seconds");
      const result = yield* Fiber.join(fiber);

      expect(result).toEqual({ idle: true });
      expect(source.checks()).toBe(3);
      expect(printed).toEqual([]);
      expect(errors).toEqual([
        "Could not read the Factory state, counting it as still running: database disk image is malformed",
      ]);
    }),
  );

  it.effect("gives up with the last error after five failed reads in a row", () =>
    Effect.gen(function* () {
      const { errors, console } = capture();
      const source = failing(["one", "two", "three", "four", "five"], 0);
      const fiber = yield* waitForIdle({
        running: source.running,
        limit: "30 minutes",
        interval: "15 seconds",
      }).pipe(Effect.provideService(Console.Console, console), Effect.flip, Effect.forkChild);

      yield* TestClock.adjust("1 minute");
      const error = yield* Fiber.join(fiber);

      expect(error.message).toBe("five");
      expect(source.checks()).toBe(5);
      expect(errors).toHaveLength(1);
    }),
  );

  it.effect("starts counting failed reads again after a good one", () =>
    Effect.gen(function* () {
      const { console } = capture();
      let checks = 0;
      const pattern = [false, false, false, false, true, false, false, false, false];
      const running = Effect.suspend(() => {
        const ok = pattern[checks++];
        if (ok === undefined) return Effect.succeed(0);
        return ok
          ? Effect.succeed(1)
          : Effect.fail(new FactoryStateReadError({ cause: `check ${checks}` }));
      });
      const fiber = yield* waitForIdle({
        running,
        limit: "30 minutes",
        interval: "15 seconds",
      }).pipe(Effect.provideService(Console.Console, console), Effect.forkChild);

      yield* TestClock.adjust("3 minutes");
      const result = yield* Fiber.join(fiber);

      expect(result).toEqual({ idle: true });
      expect(checks).toBe(10);
    }),
  );

  it.effect("ends at once when no stage is running", () =>
    Effect.gen(function* () {
      const { printed, console } = capture();
      const source = counts([0]);
      const result = yield* waitForIdle({
        running: source.running,
        limit: "30 minutes",
        interval: "15 seconds",
      }).pipe(Effect.provideService(Console.Console, console));

      expect(result).toEqual({ idle: true });
      expect(source.checks()).toBe(1);
      expect(printed).toEqual([]);
    }),
  );

  it.effect("waits while a stage runs and ends when it finishes", () =>
    Effect.gen(function* () {
      const { printed, console } = capture();
      const source = counts([2, 2, 1, 0]);
      const fiber = yield* waitForIdle({
        running: source.running,
        limit: "30 minutes",
        interval: "15 seconds",
      }).pipe(Effect.provideService(Console.Console, console), Effect.forkChild);

      yield* TestClock.adjust("15 seconds");
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("30 seconds");
      const result = yield* Fiber.join(fiber);

      expect(result).toEqual({ idle: true });
      expect(source.checks()).toBe(4);
      expect(printed).toEqual(["Waiting for 2 Factory deliveries to finish their stage"]);
    }),
  );

  it.effect("gives up at its limit and reports how many deliveries still run", () =>
    Effect.gen(function* () {
      const { printed, console } = capture();
      const source = counts([1, 3]);
      const fiber = yield* waitForIdle({
        running: source.running,
        limit: "1 minute",
        interval: "15 seconds",
      }).pipe(Effect.provideService(Console.Console, console), Effect.forkChild);

      yield* TestClock.adjust("45 seconds");
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("15 seconds");
      const result = yield* Fiber.join(fiber);

      expect(result).toEqual({ idle: false, running: 3 });
      expect(printed).toEqual(["Waiting for 1 Factory delivery to finish their stage"]);
    }),
  );
});

const withState = <A, E>(
  setup: (db: NodeSqlite.DatabaseSync) => void,
  use: (statePath: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "fd-factory-idle-test-" });
    const statePath = path.join(dir, "statev2.sqlite");
    const db = new NodeSqlite.DatabaseSync(statePath);
    db.exec("PRAGMA journal_mode = WAL");
    setup(db);
    // Left open, as the running app leaves it: committed rows may sit only in the WAL.
    yield* Effect.addFinalizer(() => Effect.sync(() => db.close()));
    return yield* use(statePath);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const factoryTables = (db: NodeSqlite.DatabaseSync) => {
  db.exec(
    `CREATE TABLE fd_factory_deliveries (delivery_id TEXT PRIMARY KEY, status TEXT NOT NULL)`,
  );
  db.exec(`CREATE TABLE fd_factory_stage_runs (
    delivery_id TEXT NOT NULL, stage TEXT NOT NULL, attempt INTEGER NOT NULL,
    outcome TEXT, finished_at TEXT)`);
};

describe("countRunningDeliveries", () => {
  it.effect("counts nothing running in a state with no Factory tables", () =>
    withState(
      (db) => db.exec("CREATE TABLE projection_threads (thread_id TEXT)"),
      (statePath) => countRunningDeliveries(statePath),
    ).pipe(Effect.map((running) => expect(running).toBe(0))),
  );

  it.effect("counts nothing running when there is no state at all", () =>
    countRunningDeliveries("/nonexistent/fd-factory-idle/statev2.sqlite").pipe(
      Effect.provide(NodeServices.layer),
      Effect.map((running) => expect(running).toBe(0)),
    ),
  );

  it.effect("counts nothing running while a delivery waits for its plan's approval", () =>
    withState(
      (db) => {
        factoryTables(db);
        // The worker keeps the attempt open at the approve_plan gate, though no run is in flight.
        db.exec(`INSERT INTO fd_factory_deliveries VALUES ('w', 'waiting')`);
        db.exec(`INSERT INTO fd_factory_stage_runs VALUES
          ('w', 'plan', 1, 'succeeded', '2026-12-10'),
          ('w', 'approve_plan', 1, NULL, NULL)`);
      },
      (statePath) => countRunningDeliveries(statePath),
    ).pipe(Effect.map((running) => expect(running).toBe(0))),
  );

  it.effect("counts each delivery with an unfinished stage run once, from a copy", () =>
    withState(
      (db) => {
        factoryTables(db);
        db.exec(`INSERT INTO fd_factory_deliveries VALUES
          ('a', 'running'), ('b', 'running'), ('c', 'running'), ('d', 'cancelled')`);
        db.exec(`INSERT INTO fd_factory_stage_runs VALUES
          ('a', 'author', 1, 'succeeded', '2026-12-10'),
          ('a', 'review', 1, NULL, NULL),
          ('a', 'review', 2, NULL, NULL),
          ('b', 'author', 1, NULL, NULL),
          ('c', 'author', 1, 'succeeded', '2026-12-10'),
          ('d', 'author', 1, NULL, NULL)`);
      },
      (statePath) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const before = yield* fs.readDirectory(statePath.slice(0, statePath.lastIndexOf("/")));
          const running = yield* countRunningDeliveries(statePath);
          const after = yield* fs.readDirectory(statePath.slice(0, statePath.lastIndexOf("/")));
          expect(running).toBe(2);
          expect(after.toSorted()).toEqual(before.toSorted());
        }),
    ),
  );

  it.effect("fails rather than dies when the copy is not a database", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "fd-factory-idle-test-" });
      const statePath = path.join(dir, "statev2.sqlite");
      yield* fs.writeFileString(statePath, "not a database, just a torn copy ".repeat(200));
      const error = yield* countRunningDeliveries(statePath).pipe(Effect.flip);
      expect(error.message).toMatch(/not a database/);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
