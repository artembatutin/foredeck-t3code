import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { hostFailureOf, hostNameOf, isHostFailure } from "./hostFailure.ts";

/** The pauses before the second, third and fourth attempts. */
const hostRetryDelays = [Duration.seconds(5), Duration.seconds(20), Duration.seconds(60)] as const;
/** No retry holds its caller longer than the schedule's pauses together. */
const hostRetryBudgetMillis = hostRetryDelays.reduce(
  (total, delay) => total + Duration.toMillis(delay),
  0,
);

const TIMES = ["once", "twice", "three times", "four times"];
const ATTEMPTS = ["one", "two", "three", "four"];

/**
 * A host answered every attempt to open the pull request with a server error. Fixed text naming
 * the host and the status only: the response body may quote anything.
 */
export class FactoryHostServerError extends Schema.TaggedError<FactoryHostServerError>()(
  "FactoryHostServerError",
  {
    host: Schema.String,
    /** Each attempt's status, null for one the host did not answer; the last is a status. */
    statuses: Schema.Array(Schema.NullOr(Schema.Int)),
  },
) {
  override get message(): string {
    const last = this.statuses.at(-1);
    const count = this.statuses.length;
    return this.statuses.every((status) => status === last)
      ? `${this.host} answered HTTP ${last} ${TIMES[count - 1] ?? `${count} times`}; resume to try again.`
      : `${this.host} answered HTTP ${last} on the last of ${ATTEMPTS[count - 1] ?? count} attempts; resume to try again.`;
  }
}

interface HostRetryOptions<A, E, E2, E3, R> {
  /**
   * Read before each retry: Some ends the retries with its value, as when the host did what an
   * unanswered attempt asked. A failure ends them on the attempt's own error, since trying again
   * was not shown to be safe.
   */
  readonly beforeRetry?: Effect.Effect<Option.Option<A>, E3, R>;
  /** The error the retries end on, given the last attempt's and each attempt's status. */
  readonly giveUp: (error: E, statuses: ReadonlyArray<number | null>) => E2;
}

/**
 * Retries `attempt` after a host's server error or silence, on a fixed schedule, and after a rate
 * limit whose end falls inside what is left of that schedule's total. A refusal, or a rate limit
 * with no end or one past it, fails at once with its own error, which names any end it has.
 */
const retrying = <A, E, R, E2, E3 = never, R2 = never>(
  attempt: Effect.Effect<A, E, R>,
  options: HostRetryOptions<A, E, E2, E3, R2>,
) => {
  const go = (
    statuses: ReadonlyArray<number | null>,
    waitedMillis: number,
  ): Effect.Effect<A, E | E2, R | R2> =>
    attempt.pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          if (!isHostFailure(error)) return yield* Effect.fail(error);
          const failure = hostFailureOf(error);
          const seen = [...statuses, failure.kind === "server_error" ? failure.status : null];
          let delayMillis: number | undefined;
          if (failure.kind === "server_error" || failure.kind === "unreachable") {
            const delay = hostRetryDelays[statuses.length];
            delayMillis = delay === undefined ? undefined : Duration.toMillis(delay);
          } else if (
            failure.kind === "rate_limited" &&
            failure.retryAt !== null &&
            statuses.length < hostRetryDelays.length
          ) {
            delayMillis = Math.max(0, failure.retryAt - (yield* Clock.currentTimeMillis));
          }
          if (delayMillis === undefined || waitedMillis + delayMillis > hostRetryBudgetMillis) {
            return yield* Effect.fail(options.giveUp(error, seen));
          }
          yield* Effect.logWarning("factory retries a request its host did not serve", {
            host: hostNameOf(error),
            status:
              failure.kind === "server_error"
                ? failure.status
                : failure.kind === "rate_limited"
                  ? "rate limited"
                  : "no answer",
            attempt: seen.length,
          });
          yield* Effect.sleep(Duration.millis(delayMillis));
          if (options.beforeRetry !== undefined) {
            const done = yield* options.beforeRetry.pipe(Effect.orElseSucceed(() => null));
            if (done === null) return yield* Effect.fail(error);
            if (Option.isSome(done)) return done.value;
          }
          return yield* go(seen, waitedMillis + delayMillis);
        }),
      ),
    );
  return go([], 0);
};

/**
 * Retries opening a pull request. `attempt` must take a pull request already open before creating
 * one, as `create_pr` does, so one the host served is not asked for twice. A last server error
 * fails as `FactoryHostServerError`; anything else keeps its own error.
 */
export const retryingHostFailures = <A, E, R>(attempt: Effect.Effect<A, E, R>) =>
  retrying(attempt, {
    giveUp: (error, statuses) =>
      hostFailureOf(error).kind === "server_error"
        ? new FactoryHostServerError({ host: hostNameOf(error), statuses })
        : error,
  });

/**
 * Retries a host request as `retryingHostFailures` does, keeping the last error as it is. A
 * request that must not run twice passes `beforeRetry`, which reads whether it already took.
 */
export const retryingHostRequest = <A, E, R, E3 = never, R2 = never>(
  attempt: Effect.Effect<A, E, R>,
  beforeRetry?: Effect.Effect<Option.Option<A>, E3, R2>,
) =>
  retrying(attempt, {
    giveUp: (error) => error,
    ...(beforeRetry === undefined ? {} : { beforeRetry }),
  });
