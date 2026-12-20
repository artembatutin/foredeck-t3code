import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as TestClock from "effect/testing/TestClock";

import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import { readBaseConflict, readBaseOrUnread } from "./baseConflict.ts";

const SHA = "a".repeat(40);

type Answer = "fails" | "hangs" | "fetches";

/** A driver whose fetches answer `fetches` in turn, then a tip and a merge with two conflicts. */
const scripted = (options: {
  readonly fetches: ReadonlyArray<Answer>;
  readonly pushTarget?: GitVcsDriver.GitCheckedPushTarget | null;
  readonly tip?: "reads" | "fails";
  readonly merge?: "conflicts" | "fails";
  /** What a fetch that exits non-zero writes to stderr. */
  readonly stderr?: string;
}) => {
  const ran: Array<string> = [];
  const warnings: Array<{ readonly message: string; readonly fields: unknown }> = [];
  const result = (exitCode: number, stdout = "", stderr = "") =>
    Effect.succeed({
      exitCode,
      stdout,
      stderr,
      stdoutTruncated: false,
      stderrTruncated: false,
    } as GitVcsDriver.ExecuteGitResult);
  let fetches = 0;
  const driver = {
    resolveCheckedPushTarget: () =>
      Effect.succeed(
        options.pushTarget === undefined
          ? { remoteName: "origin", branch: "feature/x", pushUrls: ["git@example.com:o/r.git"] }
          : options.pushTarget,
      ),
    execute: (input: GitVcsDriver.ExecuteGitInput) =>
      Effect.suspend(() => {
        ran.push(input.operation);
        switch (input.operation) {
          case "FactoryBaseConflict.fetch": {
            const answer = options.fetches[fetches++] ?? "fails";
            if (answer === "hangs") return Effect.never;
            return answer === "fails"
              ? result(
                  128,
                  "",
                  options.stderr ??
                    `${"x".repeat(1_000)}\nfatal: unable to access remote: timed out\n`,
                )
              : result(0);
          }
          case "FactoryBaseConflict.tip":
            return options.tip === "fails" ? result(128) : result(0, `${SHA}\n`);
          case "FactoryBaseConflict.mergeTree":
            if (options.merge === "fails") return result(128);
            return result(1, `${"b".repeat(40)}\nsrc/a.ts\nsrc/b.ts\n`);
          default:
            return result(1);
        }
      }),
  } as unknown as GitVcsDriver.GitVcsDriver["Service"];
  const logger = Logger.make(({ logLevel, message }) => {
    const [first, fields] = Array.isArray(message) ? message : [message];
    if (logLevel === "Warn" && typeof first === "string") warnings.push({ message: first, fields });
  });
  const layer = Layer.mergeAll(
    Layer.succeed(GitVcsDriver.GitVcsDriver, driver),
    Logger.layer([logger], { mergeWithExisting: false }),
  );
  const fetchCount = () => ran.filter((operation) => operation.endsWith(".fetch")).length;
  return { layer, ran, warnings, fetchCount };
};

const input = { worktreePath: "/work", branch: "feature/x", baseBranch: "main" };

/** Runs the read, moving the test clock on until it ends. */
const read = (
  layer: Layer.Layer<GitVcsDriver.GitVcsDriver>,
  reading: typeof readBaseOrUnread | typeof readBaseConflict = readBaseConflict,
) =>
  Effect.gen(function* () {
    const fiber = yield* (
      reading(input) as Effect.Effect<unknown, never, GitVcsDriver.GitVcsDriver>
    ).pipe(Effect.provide(layer), Effect.forkChild);
    for (let step = 0; step < 6; step++) {
      yield* TestClock.adjust(Duration.seconds(60));
    }
    return yield* Fiber.join(fiber);
  });

const conflicted = { branch: "main", sha: SHA, files: ["src/a.ts", "src/b.ts"] };

describe("readBaseConflict", () => {
  it.effect("tries a fetch that exited non-zero again and answers the base once it fetches", () =>
    Effect.gen(function* () {
      const world = scripted({ fetches: ["fails", "fetches"] });
      assert.deepStrictEqual(yield* read(world.layer), conflicted);
      assert.strictEqual(world.fetchCount(), 2);
      assert.deepStrictEqual(world.warnings, []);
    }),
  );

  it.effect("gives one fetch 60 seconds and tries one that ran out of time again", () =>
    Effect.gen(function* () {
      const world = scripted({ fetches: ["hangs", "fetches"] });
      const fiber = yield* readBaseConflict(input).pipe(
        Effect.provide(world.layer),
        Effect.forkChild,
      );
      yield* TestClock.adjust(Duration.seconds(59));
      assert.strictEqual(world.fetchCount(), 1);
      yield* TestClock.adjust(Duration.seconds(1));
      yield* TestClock.adjust(Duration.seconds(5));
      assert.strictEqual(world.fetchCount(), 2);
      assert.deepStrictEqual(yield* Fiber.join(fiber), conflicted);
    }),
  );

  it.effect("answers null after three failed fetches and logs the last one's failure once", () =>
    Effect.gen(function* () {
      const world = scripted({ fetches: ["fails", "hangs", "fails"] });
      assert.isNull(yield* read(world.layer));
      assert.strictEqual(world.fetchCount(), 3);
      assert.deepStrictEqual(world.ran, [
        "FactoryBaseConflict.fetch",
        "FactoryBaseConflict.fetch",
        "FactoryBaseConflict.fetch",
      ]);
      assert.strictEqual(world.warnings.length, 1);
      const [warning] = world.warnings;
      const fields = warning?.fields as Record<string, unknown>;
      assert.strictEqual(warning?.message, "factory could not fetch the pull request's base");
      assert.strictEqual(fields.remote, "origin");
      assert.strictEqual(fields.baseBranch, "main");
      assert.strictEqual(fields.lastAttempt, "exited non-zero");
      assert.strictEqual(fields.exitCode, 128);
      const stderr = fields.stderr as string;
      assert.isTrue(stderr.endsWith("fatal: unable to access remote: timed out"));
      assert.isAtMost(stderr.length, 400);
    }),
  );

  it.effect("says the last fetch ran out of time when it did", () =>
    Effect.gen(function* () {
      const world = scripted({ fetches: ["hangs", "hangs", "hangs"] });
      assert.isNull(yield* read(world.layer));
      assert.strictEqual(world.fetchCount(), 3);
      const fields = world.warnings[0]?.fields as Record<string, unknown>;
      assert.strictEqual(fields.lastAttempt, "timed out");
      assert.notProperty(fields, "exitCode");
    }),
  );

  it.effect("answers null without fetching when the branch pushes nowhere", () =>
    Effect.gen(function* () {
      const world = scripted({ fetches: ["fetches"], pushTarget: null });
      assert.isNull(yield* read(world.layer));
      assert.deepStrictEqual(world.ran, []);
    }),
  );

  it.effect("answers null without a second fetch when the fetched tip cannot be read", () =>
    Effect.gen(function* () {
      const world = scripted({ fetches: ["fetches", "fetches"], tip: "fails" });
      assert.isNull(yield* read(world.layer));
      assert.deepStrictEqual(world.ran, ["FactoryBaseConflict.fetch", "FactoryBaseConflict.tip"]);
    }),
  );

  it.effect("answers null without a second fetch when the merge cannot be read", () =>
    Effect.gen(function* () {
      const world = scripted({ fetches: ["fetches", "fetches"], merge: "fails" });
      assert.isNull(yield* read(world.layer));
      assert.strictEqual(world.fetchCount(), 1);
    }),
  );
});

describe("why a base could not be read", () => {
  const unreadOf = (world: ReturnType<typeof scripted>) =>
    read(world.layer, readBaseOrUnread).pipe(
      Effect.map((answer) => (answer as { readonly unread?: string }).unread),
    );

  it.effect("names the time limit, the attempts and the seconds the read took", () =>
    Effect.gen(function* () {
      const world = scripted({ fetches: ["hangs", "hangs", "hangs"] });
      assert.strictEqual(
        yield* unreadOf(world),
        "The last of 3 fetches of main ran past its 60 second limit; the read gave up 205 seconds after the first began.",
      );
    }),
  );

  it.effect("names the exit code and the end of what git wrote, without credentials", () =>
    Effect.gen(function* () {
      const world = scripted({
        fetches: ["fails", "fails", "fails"],
        stderr: `${"x".repeat(1_000)}\nfatal: unable to access 'https://user:secret@example.com/o/r.git/': Could not resolve host\n`,
      });
      const unread = (yield* unreadOf(world)) ?? "";
      assert.match(unread, /^The last of 3 fetches of main exited 128: x+ fatal: unable to access/);
      assert.isTrue(
        unread.endsWith("'https://example.com/o/r.git/': Could not resolve host"),
        unread,
      );
      assert.notInclude(unread, "user:secret");
      assert.isAtMost(unread.length, 300);
    }),
  );

  it.effect("redacts credentials the cut to the end of stderr would split from their URL", () =>
    Effect.gen(function* () {
      // The last 200 characters begin at the `//` after `https:`.
      const tail = "//user:secret@example.com/o/r.git/': Could not resolve host ";
      const world = scripted({
        fetches: ["fails", "fails", "fails"],
        stderr: `fatal: unable to access 'https:${tail}${"y".repeat(200 - tail.length)}\n`,
      });
      const unread = (yield* unreadOf(world)) ?? "";
      assert.match(unread, /^The last of 3 fetches of main exited 128: /);
      assert.include(unread, "example.com/o/r.git/': Could not resolve host");
      assert.notInclude(unread, "user:secret");
      assert.notInclude(unread, "secret");
    }),
  );

  it.effect("says the branch has no remote to fetch from", () =>
    Effect.gen(function* () {
      const world = scripted({ fetches: ["fetches"], pushTarget: null });
      assert.strictEqual(
        yield* unreadOf(world),
        "The branch has no remote to fetch its base from.",
      );
    }),
  );

  it.effect("says the fetched tip could not be read", () =>
    Effect.gen(function* () {
      const world = scripted({ fetches: ["fetches"], tip: "fails" });
      assert.strictEqual(yield* unreadOf(world), "The fetched tip of main could not be read.");
    }),
  );

  it.effect("says the trial merge could not be read", () =>
    Effect.gen(function* () {
      const world = scripted({ fetches: ["fetches"], merge: "fails" });
      assert.strictEqual(
        yield* unreadOf(world),
        "A trial merge of main into the branch could not be read.",
      );
    }),
  );

  it.effect("gives no reason for a base that reads", () =>
    Effect.gen(function* () {
      const world = scripted({ fetches: ["fetches"] });
      assert.deepStrictEqual(yield* read(world.layer, readBaseOrUnread), conflicted);
    }),
  );
});
