import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { boundBlockLog, readLogTail } from "./logTail.ts";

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

describe("boundBlockLog", () => {
  const numbered = (count: number) => Array.from({ length: count }, (_, i) => `line ${i + 1}`);

  it("keeps the last 20 of 30 lines and says the log was cut", () => {
    assert.deepStrictEqual(boundBlockLog({ text: numbered(30).join("\n"), cut: false }), {
      text: numbered(30).slice(10).join("\n"),
      cut: true,
    });
  });

  it("keeps a short log whole and says it was not cut", () => {
    const text = 'npm error Missing script: "nope"\nnpm error A complete log is elsewhere';
    assert.deepStrictEqual(boundBlockLog({ text, cut: false }), { text, cut: false });
  });

  it("says a log read cut is cut, though its end fits", () => {
    assert.deepStrictEqual(boundBlockLog({ text: "FAIL", cut: true }), { text: "FAIL", cut: true });
  });

  it("holds one very long line to its last 4,000 characters", () => {
    const line = "a".repeat(5_000) + "THE END";
    assert.deepStrictEqual(boundBlockLog({ text: line, cut: false }), {
      text: line.slice(-4_000),
      cut: true,
    });
  });

  it("removes colour codes and carriage returns", () => {
    assert.deepStrictEqual(
      boundBlockLog({
        text: "\u001b[31mFAIL\u001b[39m src/a.test.ts\r\n\u001b[1mdone\u001b[22m",
        cut: false,
      }),
      { text: "FAIL src/a.test.ts\ndone", cut: false },
    );
  });

  it("drops the lines that only point at npm's own log, on one line or two", () => {
    const missing = 'npm error Missing script: "nope"';
    assert.deepStrictEqual(
      boundBlockLog({
        text: [
          missing,
          "npm error A complete log of this run can be found in: /Users/owner/.npm/_logs/2026-12-06T10_00_00_000Z-debug-0.log",
        ].join("\n"),
        cut: false,
      }),
      { text: missing, cut: false },
    );
    assert.deepStrictEqual(
      boundBlockLog({
        text: [
          missing,
          "npm ERR! A complete log of this run can be found in:",
          "npm ERR!     /Users/owner/.npm/_logs/2026-12-06T10_00_00_000Z-debug-0.log",
        ].join("\n"),
        cut: false,
      }),
      { text: missing, cut: false },
    );
  });

  it("keeps a pointer at a tool's own log when nothing else is left", () => {
    const text =
      "npm error A complete log of this run can be found in: /Users/owner/.npm/_logs/debug-0.log";
    assert.deepStrictEqual(boundBlockLog({ text, cut: false }), { text, cut: false });
  });

  it("shows nothing for a log with no visible text", () => {
    assert.strictEqual(boundBlockLog({ text: "\u001b[0m\n", cut: false }), undefined);
  });
});
