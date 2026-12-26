import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  boundedHostMessage,
  WorkDomainError,
  WorkForbidden,
  WorkInvalid,
  WorkItemNotFound,
  WorkRateLimited,
  WorkUnauthenticated,
  WorkUnavailable,
} from "../../errors.ts";

/**
 * The Sentry REST transport. URLs are built only from the configured site's origin; a `Link`
 * header gives a cursor and is never followed. Reads retry, writes never do. A 429 pauses the site
 * in the server-wide registry, and each window's last share is kept for interactive requests.
 */

const REQUEST_TIMEOUT = Duration.seconds(30);
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const SITE_CONCURRENCY = 4;
/** The share of a rate-limit window background reads leave for interactive requests. */
const INTERACTIVE_RESERVE = 0.25;
const SENTRY_PROVIDER = SourceControlProviderKind.make("sentry");
const HEADER_SAFE = /^[\x21-\x7e]+$/u;
const API_PREFIX = "/api/0/";

export interface SentryRequest {
  readonly operation: string;
  /** A read is retried with backoff after a network failure or a 5xx; a write never is. */
  readonly kind: "read" | "write";
  readonly method?: "GET" | "POST" | "PUT";
  /** Relative to the site, starting with `/api/0/`. Query strings are passed in `query`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string | ReadonlyArray<string>>>;
  readonly body?: unknown;
  /** User-initiated: may spend the reserve and go through a pause background reads caused. */
  readonly interactive: boolean;
  /** The item a 404 names, so it reads as not found instead of a bad request. */
  readonly itemId?: string;
}

export interface SentryResponse {
  readonly status: number;
  readonly body: string;
  /** The cursor of the next page, when the answer says that page has results. */
  readonly nextCursor: string | undefined;
}

export interface SentryApiOptions {
  /** Extra attempts for reads after a network failure or a 5xx answer. */
  readonly readRetries?: number;
}

/** The site's origin, or a reason it cannot be used. A token only ever travels over https. */
export const sentrySiteOrigin = (baseUrl: string): { origin: string } | { error: string } => {
  let url: URL;
  try {
    url = new URL(baseUrl.trim());
  } catch {
    return { error: "Enter the Sentry site as a URL, such as https://sentry.io." };
  }
  if (url.protocol !== "https:") return { error: "The Sentry site must use https." };
  if (url.username !== "" || url.password !== "") {
    return { error: "The Sentry site URL must not carry credentials." };
  }
  return { origin: url.origin };
};

/**
 * The cursor of the next page from a `Link` header, when Sentry says that page has results:
 * `<url>; rel="next"; results="true"; cursor="0:100:0"`.
 */
const nextCursorOf = (link: string | undefined): string | undefined => {
  for (const part of (link ?? "").split(/,\s*(?=<)/)) {
    if (!/;\s*rel="next"/.test(part) || !/;\s*results="true"/.test(part)) continue;
    const cursor = /;\s*cursor="([^"]+)"/.exec(part)?.[1];
    if (cursor !== undefined) return cursor;
  }
  return undefined;
};

const decodeErrorBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ detail: Schema.String })),
);

/** Sentry's own `detail` of a refusal, never the rest of a body. */
const errorDetail = (body: string): string | undefined =>
  Option.match(decodeErrorBody(body), {
    onNone: () => undefined,
    onSome: ({ detail }) => (detail.trim().length === 0 ? undefined : boundedHostMessage(detail)),
  });

const headerNumber = (value: string | undefined): number | undefined => {
  const parsed = value === undefined || value.trim() === "" ? Number.NaN : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/** The window Sentry last reported for a site: what is left of it and when it starts over. */
interface Quota {
  readonly limit: number;
  readonly remaining: number;
  readonly resetAt: number;
}

/** A failure worth retrying for a read; unwrapped before it leaves the transport. */
class RetryableFailure extends Schema.TaggedError<RetryableFailure>()("RetryableFailure", {
  error: WorkDomainError,
}) {}

export const make = Effect.fn("SentryApi.make")(function* (options: SentryApiOptions = {}) {
  const http = yield* HttpClient.HttpClient;
  const rateLimit = yield* SourceControlRateLimit.SourceControlRateLimit;
  const siteLocks = new Map<string, Semaphore.Semaphore>();
  const quotas = new Map<string, Quota>();
  const readRetries = options.readRetries ?? 3;

  const lockFor = (origin: string) => {
    let lock = siteLocks.get(origin);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(SITE_CONCURRENCY);
      siteLocks.set(origin, lock);
    }
    return lock;
  };

  const recordQuota = (origin: string, headers: Readonly<Record<string, string | undefined>>) => {
    const limit = headerNumber(headers["x-sentry-rate-limit-limit"]);
    const remaining = headerNumber(headers["x-sentry-rate-limit-remaining"]);
    const reset = headerNumber(headers["x-sentry-rate-limit-reset"]);
    if (limit === undefined || remaining === undefined || reset === undefined) return;
    quotas.set(origin, { limit, remaining, resetAt: reset * 1_000 });
  };

  const request: (
    baseUrl: string,
    token: string | undefined,
    input: SentryRequest,
  ) => Effect.Effect<SentryResponse, WorkDomainError> = Effect.fn("SentryApi.request")(function* (
    baseUrl: string,
    token: string | undefined,
    input: SentryRequest,
  ) {
    const site = sentrySiteOrigin(baseUrl);
    if ("error" in site) return yield* new WorkInvalid({ detail: site.error });
    if (token === undefined) {
      return yield* new WorkUnauthenticated({ detail: "Add the Sentry auth token for this site." });
    }
    if (!HEADER_SAFE.test(token)) {
      return yield* new WorkUnauthenticated({
        detail: "The Sentry token contains characters a request cannot carry.",
      });
    }
    const host = new URL(site.origin).host;
    const key = { provider: SENTRY_PROVIDER, host };
    const url = new URL(input.path, site.origin);
    if (url.origin !== site.origin || !url.pathname.startsWith(API_PREFIX)) {
      return yield* new WorkInvalid({ detail: "Refused a Sentry request outside the site's API." });
    }
    for (const [name, value] of Object.entries(input.query ?? {})) {
      for (const entry of typeof value === "string" ? [value] : value) {
        url.searchParams.append(name, entry);
      }
    }
    const method = input.method ?? "GET";
    const base =
      method === "GET"
        ? HttpClientRequest.get(url)
        : method === "POST"
          ? HttpClientRequest.post(url)
          : HttpClientRequest.put(url);
    const prepared = base.pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.bearerToken(token),
      input.body === undefined
        ? (request) => request
        : HttpClientRequest.bodyJsonUnsafe(input.body),
    );

    const attempt = Effect.gen(function* () {
      const lease = yield* rateLimit.check(key, { allowPaused: input.interactive }).pipe(
        Effect.mapError(
          (paused) =>
            new WorkRateLimited({
              retryAt: DateTime.formatIso(DateTime.makeUnsafe(paused.retryAt)),
            }),
        ),
      );
      const quota = quotas.get(site.origin);
      const now = yield* Clock.currentTimeMillis;
      // What is left of the window is the owner's: a background read waits for the next one.
      if (
        !input.interactive &&
        quota !== undefined &&
        quota.resetAt > now &&
        quota.remaining <= Math.ceil(quota.limit * INTERACTIVE_RESERVE)
      ) {
        return yield* new WorkRateLimited({
          retryAt: DateTime.formatIso(DateTime.makeUnsafe(quota.resetAt)),
        });
      }
      const response = yield* http.execute(prepared).pipe(
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.mapError(
          (cause) =>
            new RetryableFailure({
              error: new WorkUnavailable({ detail: `Could not reach Sentry at ${host}.`, cause }),
            }),
        ),
      );
      recordQuota(site.origin, response.headers);
      const collected = yield* collectUint8StreamText({
        stream: response.stream,
        maxBytes: MAX_BODY_BYTES,
      }).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "EmptyBodyError",
          () => Effect.succeed({ text: "", truncated: false }),
        ),
        Effect.mapError(
          (cause) =>
            new RetryableFailure({
              error: new WorkUnavailable({ detail: "The Sentry answer could not be read.", cause }),
            }),
        ),
      );
      if (collected.truncated) {
        return yield* new WorkUnavailable({ detail: "The Sentry answer was too large to read." });
      }
      const status = response.status;
      if (status >= 200 && status < 300) {
        yield* rateLimit.recordSuccess({ ...key, lease });
        return {
          status,
          body: collected.text,
          nextCursor: nextCursorOf(response.headers["link"]),
        };
      }
      if (status === 429) {
        const retryAt =
          SourceControlRateLimit.retryAtFromHeader(response.headers["retry-after"], now) ??
          quotas.get(site.origin)?.resetAt;
        yield* rateLimit.recordRateLimit({ ...key, lease, retryAt });
        return yield* new WorkRateLimited(
          retryAt === undefined || retryAt <= now
            ? {}
            : { retryAt: DateTime.formatIso(DateTime.makeUnsafe(retryAt)) },
        );
      }
      if (status === 401) {
        return yield* new WorkUnauthenticated({
          detail: `Sentry refused the token for ${host}. Check the auth token.`,
        });
      }
      if (status === 403) {
        return yield* new WorkForbidden({
          detail: errorDetail(collected.text) ?? "Sentry does not allow this token to do that.",
        });
      }
      if (status === 404) {
        return yield* input.itemId === undefined
          ? new WorkInvalid({ detail: "Sentry could not find that organization or resource." })
          : new WorkItemNotFound({ itemId: input.itemId });
      }
      if (status >= 400 && status < 500) {
        return yield* new WorkInvalid({
          detail: errorDetail(collected.text) ?? `Sentry refused the request (HTTP ${status}).`,
        });
      }
      return yield* new RetryableFailure({
        error: new WorkUnavailable({
          detail: `Sentry answered HTTP ${status} to ${input.operation}.`,
        }),
      });
    });

    // The backoff sleeps outside the site's permits so it never holds up other requests.
    const once = lockFor(site.origin).withPermits(1)(attempt);
    return yield* (
      input.kind === "read" && readRetries > 0
        ? once.pipe(
            Effect.retry({
              while: (error) => error._tag === "RetryableFailure",
              times: readRetries,
              schedule: Schedule.exponential(Duration.millis(500)).pipe(Schedule.jittered),
            }),
          )
        : once
    ).pipe(Effect.catchTags({ RetryableFailure: (failure) => Effect.fail(failure.error) }));
  });

  return { request };
});

export type SentryApi = Effect.Success<ReturnType<typeof make>>;
