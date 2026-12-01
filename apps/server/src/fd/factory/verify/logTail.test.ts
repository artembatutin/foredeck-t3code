import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { readLogTail } from "./logTail.ts";

const writeLog = Effect.fn(function* (content: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-log-tail-" });
  const logPath = path.join(dir, "verify-1.log");
  yield* fileSystem.writeFileString(logPath, content);
  return logPath;
});

describe("readLogTail", () => {
  it.effect("reads a log that fits whole and says it was not cut", () =>
    Effect.gen(function* () {
      const logPath = yield* writeLog("FAIL src/a.test.ts\nAssertionError\n\n");
      assert.deepStrictEqual(yield* readLogTail(logPath), {
        text: "FAIL src/a.test.ts\nAssertionError",
        cut: false,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "keeps the last 6 KiB from the first full line of a longer log and says it was cut",
    () =>
      Effect.gen(function* () {
        const early = "src/engine.test.ts:344 error TS2322\n";
        const filler = "suggestion TS377141 some long line of typecheck noise\n".repeat(200);
        const end = "FAIL  typecheck (3 packages)\n";
        const content = early + filler + end;
        const logPath = yield* writeLog(content);
        const last = content.slice(content.length - 6 * 1024);
        const expected = last.slice(last.indexOf("\n") + 1).trimEnd();
        const { text, cut } = yield* readLogTail(logPath);
        assert.strictEqual(text, expected);
        assert.isTrue(cut);
        assert.notInclude(text, "TS2322");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
