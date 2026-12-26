import { assert, it } from "@effect/vitest";
import { ProviderSessionId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

import {
  authorCommits,
  git,
  makeFakeProvider,
  verifyCommands,
  withProject,
} from "./deliveryHarness.ts";

const second = (stat: FileSystem.File.Info) =>
  Math.floor(Option.getOrThrow(stat.mtime).getTime() / 1000);

// Core refreshes a new worktree's index and, when that lands in the checkout's own second, swaps a
// second refresh in later under index.lock. A test commits as the author right after the launch,
// so a swap still to come could fail that commit (fd-jkf3vr).
it.live("hands the author a worktree whose index core has finished refreshing", () =>
  withProject(verifyCommands.passes, (world) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const indexFiles: Array<string> = [];
      world.gitProcesses.before = (command) => {
        const indexFile = command.options.env?.GIT_INDEX_FILE;
        if (indexFile !== undefined) {
          indexFiles.push(Redacted.isRedacted(indexFile) ? Redacted.value(indexFile) : indexFile);
        }
        return Effect.succeed(command);
      };
      const author = yield* world.start;

      const index = path.resolve(
        author.worktreePath,
        yield* git(author.worktreePath, ["rev-parse", "--git-path", "index"]),
      );
      const indexSecond = second(yield* fileSystem.stat(index));
      const tracked = (yield* git(author.worktreePath, ["ls-files"])).split("\n");
      for (const file of tracked) {
        const fileSecond = second(yield* fileSystem.stat(path.join(author.worktreePath, file)));
        assert.isBelow(fileSecond, indexSecond, `${file} is racily clean in the index`);
      }
      yield* authorCommits(author.worktreePath, "feat: add the export button");
      assert.deepStrictEqual(
        indexFiles.filter((file) => file.endsWith(".t3-refresh")),
        [],
        "core refreshed a copy of the index to swap in later",
      );
    }),
  ),
);

it.live("keeps each simulated session's turn events on its own stream", () =>
  withProject(verifyCommands.passes, (world) =>
    Effect.gen(function* () {
      const author = yield* world.start;
      const original = world.provider.started.find(({ runId }) => runId === author.runId);
      if (original === undefined) return assert.fail("The author never started.");
      const provider = yield* makeFakeProvider;
      const open = (id: string) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make(`thread-${id}`);
          const input = {
            threadId,
            modelSelection: original.modelSelection,
            runtimePolicy: original.runtimePolicy,
          };
          const session = yield* provider.adapter.openSession({
            ...input,
            providerSessionId: ProviderSessionId.make(`session-${id}`),
          });
          const turn = {
            ...original,
            threadId,
            runId: RunId.make(`run-${id}`),
            providerThread: yield* session.ensureThread(input),
          };
          return { session, turn };
        });
      const first = yield* open("first");
      const second = yield* open("second");

      // Publish the second session first, then consume the first session first. A shared queue
      // deterministically hands the wrong run's notifications to that subscriber.
      yield* second.session.startTurn(second.turn);
      yield* provider.say(second.turn, "Second session result");
      yield* provider.endTurn(second.turn, "completed");
      yield* first.session.startTurn(first.turn);
      yield* provider.say(first.turn, "First session result");
      yield* provider.endTurn(first.turn, "completed");
      for (const { session, turn } of [first, second]) {
        const events = yield* session.events.pipe(Stream.take(4), Stream.runCollect);
        assert.deepStrictEqual(
          events.map((event) => event.type),
          ["provider_turn.updated", "message.updated", "provider_turn.updated", "turn.terminal"],
        );
        for (const event of events) {
          if (event.type === "message.updated") {
            assert.strictEqual(event.message.runId, turn.runId);
          } else if (event.type === "provider_turn.updated") {
            assert.strictEqual(event.providerTurn.providerThreadId, turn.providerThread.id);
          } else if (event.type === "turn.terminal") {
            assert.strictEqual(event.providerThreadId, turn.providerThread.id);
            assert.strictEqual(event.status, "completed");
          }
        }
      }
    }).pipe(Effect.scoped),
  ),
);
