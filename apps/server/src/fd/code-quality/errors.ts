import { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import { CodeQualityError } from "@t3tools/contracts/fd/code-quality";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * Domain errors of the code quality feature. Messages are built from attributes, never from a
 * cause, and a SonarQube message is bounded before it travels. Transports map all of them to
 * the wire `CodeQualityError` with `toCodeQualityError`.
 */

const HOST_MESSAGE_MAX = 300;

/** A message SonarQube wrote, cut to a length safe to show and to hand an agent. */
export const boundedSonarMessage = (message: string): string => {
  const text = message.replaceAll(/\s+/g, " ").trim();
  return text.length <= HOST_MESSAGE_MAX ? text : `${text.slice(0, HOST_MESSAGE_MAX - 1)}…`;
};

export class CodeQualityNotConfigured extends Schema.TaggedError<CodeQualityNotConfigured>()(
  "CodeQualityNotConfigured",
  {},
) {
  override get message(): string {
    return "This project has no SonarQube connection. Add one in the project's settings.";
  }
}

export class CodeQualityInvalid extends Schema.TaggedError<CodeQualityInvalid>()(
  "CodeQualityInvalid",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class CodeQualityUnauthenticated extends Schema.TaggedError<CodeQualityUnauthenticated>()(
  "CodeQualityUnauthenticated",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class CodeQualityForbidden extends Schema.TaggedError<CodeQualityForbidden>()(
  "CodeQualityForbidden",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class CodeQualityNotFound extends Schema.TaggedError<CodeQualityNotFound>()(
  "CodeQualityNotFound",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class CodeQualityRateLimited extends Schema.TaggedError<CodeQualityRateLimited>()(
  "CodeQualityRateLimited",
  {},
) {
  override get message(): string {
    return "SonarQube is rate limiting requests. Try again shortly.";
  }
}

/** The server is unreachable or answered something that cannot be read. */
export class CodeQualityUnavailable extends Schema.TaggedError<CodeQualityUnavailable>()(
  "CodeQualityUnavailable",
  { detail: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

export class CodeQualityPermissionDenied extends Schema.TaggedError<CodeQualityPermissionDenied>()(
  "CodeQualityPermissionDenied",
  { requiredPermission: AuthEnvironmentScope },
) {
  override get message(): string {
    return `This code quality action requires the ${this.requiredPermission} permission.`;
  }
}

export const CodeQualityDomainError = Schema.Union([
  CodeQualityNotConfigured,
  CodeQualityInvalid,
  CodeQualityUnauthenticated,
  CodeQualityForbidden,
  CodeQualityNotFound,
  CodeQualityRateLimited,
  CodeQualityUnavailable,
  CodeQualityPermissionDenied,
]);
export type CodeQualityDomainError = typeof CodeQualityDomainError.Type;

/** A failure SonarQube itself answered, as opposed to one of this server's own refusals. */
export type SonarError =
  | CodeQualityInvalid
  | CodeQualityUnauthenticated
  | CodeQualityForbidden
  | CodeQualityNotFound
  | CodeQualityRateLimited
  | CodeQualityUnavailable;

const REASONS = {
  CodeQualityNotConfigured: "not_configured",
  CodeQualityInvalid: "invalid_request",
  CodeQualityUnauthenticated: "unauthenticated",
  CodeQualityForbidden: "forbidden",
  CodeQualityNotFound: "not_found",
  CodeQualityRateLimited: "rate_limited",
  CodeQualityUnavailable: "unavailable",
  CodeQualityPermissionDenied: "permission_denied",
} as const;

export const toCodeQualityError = (error: CodeQualityDomainError): CodeQualityError =>
  new CodeQualityError({ reason: REASONS[error._tag], message: error.message });

/**
 * Who is calling, derived by the transport (the WebSocket session or the MCP invocation), never
 * from a client-declared permission.
 */
export interface CodeQualityActor {
  /** `session:<id>` for the owner, `thread:<id>` or `client:<id>` for an agent. */
  readonly id: string;
  readonly grants: ReadonlyArray<AuthEnvironmentScope>;
  readonly label: string;
}

export const requireGrant = (
  actor: CodeQualityActor,
  scope: AuthEnvironmentScope,
): Effect.Effect<void, CodeQualityPermissionDenied> =>
  actor.grants.includes(scope)
    ? Effect.void
    : Effect.fail(new CodeQualityPermissionDenied({ requiredPermission: scope }));

/** Whether the actor is an agent rather than the owner's own session. */
export const isAgentActor = (actor: CodeQualityActor): boolean => !actor.id.startsWith("session:");
