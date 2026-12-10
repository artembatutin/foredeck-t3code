// @effect-diagnostics nodeBuiltinImport:off - The state copy is read with the built-in SQLite driver; the script has no server runtime.
import * as NodeSqlite from "node:sqlite";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

// `node scripts/fd/factoryIdle.ts [--wait <minutes>] [--state <statev2.sqlite>]` exits 0 once no
// Factory stage runs in any project, or 2 when deliveries still run at the limit. install-desktop.sh
// runs it before quitting Foredeck, since quitting interrupts a running stage.

/**
 * How many deliveries have a stage running, read from a copy of the state database: the live one
 * belongs to the running app and is never opened here. A state without Factory tables has none.
 */
export const countRunningDeliveries = Effect.fn("factoryIdle.countRunningDeliveries")(function* (
  statePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(statePath))) return 0;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "fd-factory-idle-" });
  const copy = path.join(dir, "state.sqlite");
  yield* fs.copyFile(statePath, copy);
  // Recent commits sit in the write-ahead log until a checkpoint, so it is copied too.
  if (yield* fs.exists(`${statePath}-wal`)) yield* fs.copyFile(`${statePath}-wal`, `${copy}-wal`);
  return yield* Effect.acquireUseRelease(
    Effect.sync(() => new NodeSqlite.DatabaseSync(copy)),
    (db) =>
      Effect.sync(() => {
        const tables = db
          .prepare(
            `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'
               AND name IN ('fd_factory_stage_runs', 'fd_factory_deliveries')`,
          )
          .get();
        if (Number(tables?.n) < 2) return 0;
        // A run is active until it has an outcome, but an ended delivery's leftover run is not,
        // nor the attempt the worker keeps open while a `waiting` plan awaits its owner.
        const row = db
          .prepare(
            `SELECT COUNT(DISTINCT r.delivery_id) AS n FROM fd_factory_stage_runs r
               JOIN fd_factory_deliveries d ON d.delivery_id = r.delivery_id
               WHERE r.finished_at IS NULL AND d.status NOT IN ('done', 'cancelled', 'waiting')`,
          )
          .get();
        return Number(row?.n ?? 0);
      }),
    (db) => Effect.sync(() => db.close()),
  );
}, Effect.scoped);

export type IdleResult =
  | { readonly idle: true }
  | { readonly idle: false; readonly running: number };

/**
 * Checks `running` every `interval` until it reports none or `limit` has passed. Prints the count
 * once, when it first has to wait; never which deliveries they are.
 */
export const waitForIdle = Effect.fn("factoryIdle.waitForIdle")(function* <E, R>(options: {
  readonly running: Effect.Effect<number, E, R>;
  readonly limit: Duration.Input;
  readonly interval: Duration.Input;
}): Effect.fn.Return<IdleResult, E, R> {
  const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(options.limit);
  let announced = false;
  while (true) {
    const running = yield* options.running;
    if (running === 0) return { idle: true };
    if (!announced) {
      announced = true;
      yield* Console.log(
        `Waiting for ${running} Factory ${running === 1 ? "delivery" : "deliveries"} to finish their stage`,
      );
    }
    if ((yield* Clock.currentTimeMillis) >= deadline) {
      return { idle: false, running };
    }
    yield* Effect.sleep(options.interval);
  }
});

const flag = (args: ReadonlyArray<string>, name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  const minutes = Number(flag(args, "--wait") ?? 30);
  const home = process.env.T3CODE_HOME || `${process.env.HOME}/.t3`;
  const statePath = flag(args, "--state") ?? `${home}/userdata/statev2.sqlite`;
  Effect.gen(function* () {
    if (!Number.isFinite(minutes) || minutes < 0) {
      yield* Console.error(`factoryIdle: --wait takes minutes, got '${flag(args, "--wait")}'`);
      process.exitCode = 1;
      return;
    }
    const result = yield* waitForIdle({
      running: countRunningDeliveries(statePath),
      limit: Duration.minutes(minutes),
      interval: Duration.seconds(15),
    });
    if (!result.idle) {
      yield* Console.error(
        `${result.running} Factory ${result.running === 1 ? "delivery is" : "deliveries are"} still running after ${minutes} minutes`,
      );
      process.exitCode = 2;
    }
  }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
