import { assert, it } from "@effect/vitest";
import { type GitManagerServiceError } from "@t3tools/contracts/git";
import {
  SourceControlProviderError,
  SourceControlProviderKind,
} from "@t3tools/contracts/sourceControl";
import * as GitHubRequestPolicy from "@t3tools/source-control-github/server/GitHubRequestPolicy";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import { base, setup } from "../testkit/fakeHost.ts";
import { retryingHostFailures } from "./hostRetry.ts";

/** GitHub's provider error for `createChangeRequest`, its client's error under its own. */
const hostError = (cause: unknown) =>
  new SourceControlProviderError({
    provider: SourceControlProviderKind.make("github"),
    operation: "createChangeRequest",
    cwd: "/repo",
    detail: "GitHub returned HTTP 500.",
    cause: { _tag: "GitHubFailure", detail: "GitHub returned HTTP 500.", cause },
  });

/** `attempt`, signalling each of its failures on `failed`. */
const signalling = <A, E, R>(attempt: Effect.Effect<A, E, R>, failed: Queue.Queue<E>) =>
  attempt.pipe(Effect.tapError((error) => Queue.offer(failed, error)));

it.layer(base)("retryingHostFailures", (it) => {
  it.effect("takes the pull request a server error hid instead of creating it again", () =>
    Effect.gen(function* () {
      const { host, run } = yield* setup({
        generation: "generate",
        answerCreate: Effect.fail(
          hostError(
            new GitHubRequestPolicy.GitHubApiResponseError({
              host: "github.com",
              operation: "createChangeRequest",
              status: 500,
            }),
          ),
        ),
      });
      const failed = yield* Queue.unbounded<GitManagerServiceError>();

      const opening = yield* Effect.forkChild(
        retryingHostFailures(signalling(run({ action: "create_pr" }), failed)),
      );
      yield* Queue.take(failed);
      yield* TestClock.adjust("5 seconds");
      const result = yield* Fiber.join(opening);

      assert.strictEqual(host.created.length, 1);
      assert.strictEqual(result.pr.status, "opened_existing");
      assert.strictEqual(result.pr.number, 101);
    }),
  );

  it.effect("keeps a host it never reached on its own error after four tries", () =>
    Effect.gen(function* () {
      const unreached = hostError(
        new GitHubRequestPolicy.GitHubApiRequestError({
          host: "github.com",
          operation: "createChangeRequest",
          cause: new Error("socket hang up"),
        }),
      );
      const failed = yield* Queue.unbounded<SourceControlProviderError>();

      const opening = yield* Effect.forkChild(
        retryingHostFailures(signalling(Effect.fail(unreached), failed)),
      );
      // The attempt's failure, or "ended" when the retry gave up before it.
      const next = Effect.raceFirst(
        Queue.take(failed),
        Fiber.await(opening).pipe(Effect.as("ended" as const)),
      );
      for (const delay of ["5 seconds", "20 seconds", "60 seconds"] as const) {
        assert.strictEqual(yield* next, unreached);
        yield* TestClock.adjust(delay);
      }
      assert.strictEqual(yield* next, unreached);

      assert.strictEqual(yield* Fiber.join(opening).pipe(Effect.flip), unreached);
      assert.strictEqual(yield* Queue.size(failed), 0);
    }),
  );
});
