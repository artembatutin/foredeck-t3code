import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  boundedSonarMessage,
  CodeQualityForbidden,
  CodeQualityInvalid,
  CodeQualityNotFound,
  CodeQualityRateLimited,
  CodeQualityUnauthenticated,
  CodeQualityUnavailable,
  type SonarError,
} from "../errors.ts";

/**
 * The SonarQube Web API transport. URLs are built only from the configured server and always
 * under its `api/` path. Reads retry after a network failure or a 5xx; writes never do. The token
 * travels as a bearer credential, which SonarQube Server accepts from 10.0 and SonarQube Cloud
 * requires.
 */

const REQUEST_TIMEOUT = Duration.seconds(20);
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const SERVER_CONCURRENCY = 4;
const HEADER_SAFE = /^[\x21-\x7e]+$/u;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const CLOUD_HOSTS = new Set(["sonarcloud.io", "sonarqube.us", "sonarqube.au"]);

export interface SonarServer {
  /** The server's address without a trailing slash; a self-hosted server may sit under a path. */
  readonly base: string;
  readonly host: string;
  /** SonarQube Cloud names a few parameters differently and needs the organization. */
  readonly cloud: boolean;
}

/** The server a URL names, or why it cannot be used. A token only leaves this machine over https. */
export const sonarServer = (serverUrl: string): SonarServer | { readonly error: string } => {
  let url: URL;
  try {
    url = new URL(serverUrl.trim());
  } catch {
    return { error: "Enter the SonarQube server as a URL, such as https://sonarqube.example.com." };
  }
  if (url.username !== "" || url.password !== "") {
    return { error: "The SonarQube server URL must not carry credentials." };
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) {
    return { error: "The SonarQube server must use https." };
  }
  const host = url.host.toLowerCase();
  return {
    base: `${url.protocol}//${host}${url.pathname.replace(/\/+$/u, "")}`,
    host,
    cloud: CLOUD_HOSTS.has(url.hostname.toLowerCase()),
  };
};

export interface SonarRequest {
  readonly operation: string;
  /** `write` posts `params` as a form and is never retried. */
  readonly kind: "read" | "write";
  /** Under the server's `api/`, such as `issues/search`. */
  readonly endpoint: string;
  readonly params?: Readonly<Record<string, string | undefined>>;
}

const decodeErrors = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({ errors: Schema.Array(Schema.Struct({ msg: Schema.String })) }),
  ),
);

/** SonarQube's own first error message, never the rest of a body. */
const errorMessage = (body: string): string | undefined =>
  Option.match(decodeErrors(body), {
    onNone: () => undefined,
    onSome: ({ errors }) => {
      const message = errors[0]?.msg.trim() ?? "";
      return message.length === 0 ? undefined : boundedSonarMessage(message);
    },
  });

class RetryableFailure extends Schema.TaggedError<RetryableFailure>()("RetryableFailure", {
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export interface SonarApiOptions {
  /** Extra attempts for reads after a network failure or a 5xx answer. */
  readonly readRetries?: number;
}

export const make = Effect.fn("SonarApi.make")(function* (options: SonarApiOptions = {}) {
  const http = yield* HttpClient.HttpClient;
  const locks = new Map<string, Semaphore.Semaphore>();
  const readRetries = options.readRetries ?? 2;

  const lockFor = (base: string) => {
    let lock = locks.get(base);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(SERVER_CONCURRENCY);
      locks.set(base, lock);
    }
    return lock;
  };

  /** The answer's body. `token` undefined asks anonymously, which only a probe does. */
  const request: (
    server: SonarServer,
    token: string | undefined,
    input: SonarRequest,
  ) => Effect.Effect<string, SonarError> = Effect.fn("SonarApi.request")(
    function* (server, token, input) {
      if (token !== undefined && !HEADER_SAFE.test(token)) {
        return yield* new CodeQualityUnauthenticated({
          detail: "The SonarQube token contains characters a request cannot carry.",
        });
      }
      if (!/^[a-z_]+(\/[a-z_]+)+$/u.test(input.endpoint)) {
        return yield* new CodeQualityInvalid({
          detail: "Refused a request outside the SonarQube API.",
        });
      }
      const url = new URL(`${server.base}/api/${input.endpoint}`);
      const params = Object.entries(input.params ?? {}).flatMap(([name, value]) =>
        value === undefined ? [] : [[name, value] as const],
      );
      if (input.kind === "read") {
        for (const [name, value] of params) url.searchParams.append(name, value);
      }
      const prepared = (
        input.kind === "read"
          ? HttpClientRequest.get(url)
          : HttpClientRequest.post(url).pipe(
              HttpClientRequest.bodyText(
                new URLSearchParams(
                  params.map(([name, value]): [string, string] => [name, value]),
                ).toString(),
                "application/x-www-form-urlencoded",
              ),
            )
      ).pipe(
        HttpClientRequest.acceptJson,
        token === undefined ? (plain) => plain : HttpClientRequest.bearerToken(token),
      );

      const attempt = Effect.gen(function* () {
        const response = yield* http.execute(prepared).pipe(
          Effect.timeout(REQUEST_TIMEOUT),
          Effect.mapError(
            (cause) =>
              new RetryableFailure({
                detail: `Could not reach SonarQube at ${server.host}.`,
                cause,
              }),
          ),
        );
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
              new RetryableFailure({ detail: "The SonarQube answer could not be read.", cause }),
          ),
        );
        if (collected.truncated) {
          return yield* new CodeQualityUnavailable({
            detail: "The SonarQube answer was too large to read.",
          });
        }
        const status = response.status;
        if (status >= 200 && status < 300) return collected.text;
        const said = errorMessage(collected.text);
        if (status === 401) {
          return yield* new CodeQualityUnauthenticated({
            detail: `SonarQube at ${server.host} refused the token. Replace it in the project's settings.`,
          });
        }
        if (status === 403) {
          return yield* new CodeQualityForbidden({
            detail: said ?? "SonarQube does not allow this token to do that.",
          });
        }
        if (status === 404) {
          return yield* new CodeQualityNotFound({
            detail: said ?? "SonarQube could not find that.",
          });
        }
        if (status === 429) return yield* new CodeQualityRateLimited();
        if (status >= 400 && status < 500) {
          return yield* new CodeQualityInvalid({
            detail: said ?? `SonarQube refused the request (HTTP ${status}).`,
          });
        }
        return yield* new RetryableFailure({
          detail: `SonarQube answered HTTP ${status} to ${input.operation}.`,
        });
      });

      // The backoff sleeps outside the server's permits so it never holds up other requests.
      const once = lockFor(server.base).withPermits(1)(attempt);
      return yield* (
        input.kind === "read" && readRetries > 0
          ? once.pipe(
              Effect.retry({
                while: (error) => error._tag === "RetryableFailure",
                times: readRetries,
                schedule: Schedule.exponential(Duration.millis(400)).pipe(Schedule.jittered),
              }),
            )
          : once
      ).pipe(
        Effect.catchTags({
          RetryableFailure: (failure) =>
            Effect.fail(new CodeQualityUnavailable({ detail: failure.detail })),
        }),
      );
    },
  );

  return { request };
});

export type SonarApi = Effect.Success<ReturnType<typeof make>>;
