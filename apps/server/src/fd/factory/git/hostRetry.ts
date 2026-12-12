import { SourceControlProviderError } from "@t3tools/contracts";
import { builtInSourceControlDefinitions } from "@t3tools/source-control-definitions/registry";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** The pauses before the second, third and fourth attempts. */
const hostRetryDelays = [Duration.seconds(5), Duration.seconds(20), Duration.seconds(60)] as const;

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

export const isFactoryHostServerError = Schema.is(FactoryHostServerError);

const isSourceControlProviderError = Schema.is(SourceControlProviderError);

/** Errors the host clients raise when a request never got an answer, such as a dropped connection. */
const UNANSWERED_TAGS = new Set(["GitHubApiRequestError", "BitbucketRequestError"]);

type HostFailure =
  | { readonly kind: "server_error"; readonly status: number }
  | { readonly kind: "unanswered" };

/**
 * What a provider error says of the host's answer, read down its causes: a 5xx status or no answer
 * at all can pass on a later try. Anything else, a 4xx or a missing sign-in included, cannot.
 */
const hostFailureOf = (error: unknown): HostFailure | null => {
  if (!isSourceControlProviderError(error)) return null;
  let link: unknown = error.cause;
  for (let depth = 0; depth < 8 && typeof link === "object" && link !== null; depth += 1) {
    if ("status" in link && typeof link.status === "number") {
      return link.status >= 500 && link.status <= 599
        ? { kind: "server_error", status: link.status }
        : null;
    }
    if ("_tag" in link && typeof link._tag === "string" && UNANSWERED_TAGS.has(link._tag)) {
      return { kind: "unanswered" };
    }
    link = "cause" in link ? link.cause : undefined;
  }
  return null;
};

/**
 * Retries `attempt` after a host's server error or silence. It must take a pull request already
 * open before creating one, as `create_pr` does, so one the host served is not asked for twice.
 * A last server error fails as `FactoryHostServerError`; a last silence keeps its own error.
 */
export const retryingHostFailures = <A, E, R>(attempt: Effect.Effect<A, E, R>) => {
  const go = (
    statuses: ReadonlyArray<number | null>,
  ): Effect.Effect<A, E | FactoryHostServerError, R> =>
    attempt.pipe(
      Effect.catch((error) => {
        const failure = hostFailureOf(error);
        if (failure === null || !isSourceControlProviderError(error)) return Effect.fail(error);
        const seen = [...statuses, failure.kind === "server_error" ? failure.status : null];
        const delay = hostRetryDelays[statuses.length];
        if (delay !== undefined) {
          return Effect.logWarning("factory retries a pull request the host did not open", {
            provider: error.provider,
            status: failure.kind === "server_error" ? failure.status : "no answer",
            attempt: seen.length,
          }).pipe(Effect.andThen(Effect.sleep(delay)), Effect.andThen(go(seen)));
        }
        if (failure.kind === "unanswered") return Effect.fail(error);
        return Effect.fail(
          new FactoryHostServerError({
            host: builtInSourceControlDefinitions.find(error.provider)?.label ?? error.provider,
            statuses: seen,
          }),
        );
      }),
    );
  return go([]);
};
