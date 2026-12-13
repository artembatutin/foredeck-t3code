import { builtInSourceControlDefinitions } from "@t3tools/source-control-definitions/registry";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { shownText } from "./shownText.ts";

/** How a host failed, read down an error's causes. */
export type HostFailure =
  | { readonly kind: "unreachable" }
  | { readonly kind: "server_error"; readonly status: number }
  | { readonly kind: "refused"; readonly status: number | null; readonly said: string | null }
  | { readonly kind: "rate_limited"; readonly retryAt: number | null }
  | { readonly kind: "unknown"; readonly said: string | null };

/** Errors the host clients raise when a request never got an answer, such as a dropped connection. */
const UNANSWERED_TAGS = new Set(["GitHubApiRequestError", "BitbucketRequestError"]);
const REFUSAL_REASONS = new Set(["missing-tool", "unauthenticated", "forbidden", "not-found"]);
const REFUSAL_TAG = /Authentication|NotFound|NotSignedIn|Unavailable|Forbidden|Permission/;

type Link = Record<string, unknown>;

const linksOf = (error: unknown): ReadonlyArray<Link> => {
  const links: Array<Link> = [];
  let link: unknown = error;
  for (let depth = 0; depth < 10 && typeof link === "object" && link !== null; depth += 1) {
    links.push(link as Link);
    link = "cause" in link ? link.cause : undefined;
  }
  return links;
};

const stringOf = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0 ? value : null;

const hostErrorsOf = (link: Link) =>
  Array.isArray(link.githubErrors) && link.githubErrors.length > 0
    ? link.githubErrors.filter((said) => typeof said === "string").join("; ")
    : null;

/** Whether any link of `error` is a host's answer or silence, so it reads as a host failure. */
export const isHostFailure = (error: unknown) =>
  linksOf(error).some(
    (link) => typeof link.provider === "string" || typeof link.status === "number",
  );

/** What `error` says of the host's answer: the deepest status, rate limit or silence wins. */
export const hostFailureOf = (error: unknown): HostFailure => {
  const links = linksOf(error);
  // A provider's own detail, the nearest one to the caller, is what it said.
  const detail = links.map((link) => stringOf(link.detail)).find((said) => said !== null) ?? null;
  let refusal: HostFailure | null = null;
  for (const link of links) {
    const tag = typeof link._tag === "string" ? link._tag : "";
    if (typeof link.status === "number") {
      if (link.status >= 500) return { kind: "server_error", status: link.status };
      if (link.status === 429) {
        return { kind: "rate_limited", retryAt: null };
      }
      return { kind: "refused", status: link.status, said: hostErrorsOf(link) ?? detail };
    }
    if (tag.includes("RateLimit") || link.reason === "rate-limited") {
      return {
        kind: "rate_limited",
        retryAt: typeof link.retryAt === "number" ? link.retryAt : null,
      };
    }
    if (UNANSWERED_TAGS.has(tag) || /Timeout/.test(tag)) return { kind: "unreachable" };
    if (
      refusal === null &&
      ((typeof link.reason === "string" && REFUSAL_REASONS.has(link.reason)) ||
        REFUSAL_TAG.test(tag))
    ) {
      refusal = {
        kind: "refused",
        status: null,
        said: hostErrorsOf(link) ?? stringOf(link.detail) ?? stringOf(link.message) ?? detail,
      };
    }
  }
  return refusal ?? { kind: "unknown", said: detail };
};

/** The host's name, from the first link that names its provider or host. */
export const hostNameOf = (error: unknown) => {
  for (const link of linksOf(error)) {
    if (typeof link.provider === "string") {
      return builtInSourceControlDefinitions.find(link.provider)?.label ?? link.provider;
    }
    if (typeof link.host === "string") return link.host;
  }
  return "The host";
};

const retryTime = (retryAt: number) =>
  Option.match(DateTime.make(retryAt), {
    onNone: () => null,
    onSome: (at) => `${DateTime.formatIso(at).slice(0, 16).replace("T", " ")} UTC`,
  });

// Without its closing stop, since the clause goes on inside a sentence.
const said = (text: string | null) =>
  text === null ? "" : `: ${shownText(text).replace(/[.\s]+$/, "")}`;

/** One clause, starting with the host's name, saying which of the four ways the host failed. */
export const describeHostFailure = (error: unknown): string => {
  const host = hostNameOf(error);
  const failure = hostFailureOf(error);
  switch (failure.kind) {
    case "unreachable":
      return `${host} could not be reached`;
    case "server_error":
      return `${host} answered with a server error (HTTP ${failure.status})`;
    case "refused":
      return failure.status === null
        ? `${host} refused the request${said(failure.said)}`
        : `${host} refused the request with HTTP ${failure.status}${said(failure.said)}`;
    case "rate_limited": {
      const at = failure.retryAt === null ? null : retryTime(failure.retryAt);
      return at === null
        ? `${host} is rate limiting requests; try again later`
        : `${host} is rate limiting requests; try again after ${at}`;
    }
    case "unknown":
      return `${host} failed${said(failure.said)}`;
  }
};

const SIGN_IN_CHECK =
  "Check that the remote is a repository on a host that pull requests can be opened on, such as GitHub, and that this environment is signed in to it under Settings → Source control.";

/** The host's failure as a sentence, then what the owner can do about it. */
export const hostFailureSentence = (error: unknown): string => {
  const failure = hostFailureOf(error);
  const clause = describeHostFailure(error);
  switch (failure.kind) {
    case "unreachable":
    case "server_error":
      return `${clause}. Resume to try again.`;
    case "rate_limited":
      return `${clause}.`;
    case "refused":
      return failure.status === null || [401, 403, 404].includes(failure.status)
        ? `${clause}. ${SIGN_IN_CHECK}`
        : `${clause}. Fix what it names, then Resume.`;
    case "unknown":
      return `${clause}. ${SIGN_IN_CHECK}`;
  }
};
