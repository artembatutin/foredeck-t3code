import { type AuthEnvironmentScope } from "@t3tools/contracts/auth";
import { type AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { RpcScopeAuthorization } from "@t3tools/contracts/rpc";
import {
  CODE_QUALITY_WS_METHODS,
  type CodeQualityError,
  CodeQualityRpcs,
} from "@t3tools/contracts/fd/code-quality";
import * as Effect from "effect/Effect";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { RpcInstrumentation } from "../../../observability/RpcInstrumentation.ts";
import * as CodeQualityService from "../CodeQualityService.ts";
import {
  type CodeQualityActor,
  type CodeQualityDomainError,
  toCodeQualityError,
} from "../errors.ts";

/** The procedures with the server's middleware, in core's order. */
const CodeQualityServerRpcGroup = RpcGroup.make(...CodeQualityRpcs)
  .middleware(RpcScopeAuthorization)
  .middleware(RpcInstrumentation);

type Handlers = RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof CodeQualityServerRpcGroup>>;

/** The methods `ws.ts` leaves out of its own handler layer. */
export const WS_METHOD_TAGS = Object.values(CODE_QUALITY_WS_METHODS);

/** The owner's own session; grants are the connection's fixed scopes. */
export const actorFromSession = (session: {
  readonly sessionId: AuthSessionId;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}): CodeQualityActor => ({
  id: `session:${session.sessionId}`,
  grants: session.scopes,
  label: "owner",
});

const wire = <A>(
  effect: Effect.Effect<A, CodeQualityDomainError>,
): Effect.Effect<A, CodeQualityError> => Effect.mapError(effect, toCodeQualityError);

/** Thin handlers: each calls one service method and maps domain errors to the wire error. */
const wsHandlers = (service: CodeQualityService.CodeQualityServiceShape, actor: CodeQualityActor) =>
  ({
    [CODE_QUALITY_WS_METHODS.codeQualityConnectionGet]: (input) =>
      wire(service.getConnection(actor, input)),
    [CODE_QUALITY_WS_METHODS.codeQualityConnectionSave]: (input) =>
      wire(service.saveConnection(actor, input)),
    [CODE_QUALITY_WS_METHODS.codeQualityConnectionRemove]: (input) =>
      wire(service.removeConnection(actor, input)),
    [CODE_QUALITY_WS_METHODS.codeQualityConnectionTest]: (input) =>
      wire(service.testConnection(actor, input)),
    [CODE_QUALITY_WS_METHODS.codeQualityAnnotations]: (input) =>
      wire(service.annotations(actor, input)),
    [CODE_QUALITY_WS_METHODS.codeQualityIssuesTriage]: (input) =>
      wire(service.triage(actor, input)),
    [CODE_QUALITY_WS_METHODS.codeQualityIssuesDescribe]: (input) =>
      wire(service.describeIssue(actor, input)),
  }) satisfies Handlers;

/** The handler layer for one authenticated WebSocket session. */
export const layerWsRpc = (session: Parameters<typeof actorFromSession>[0]) =>
  CodeQualityServerRpcGroup.toLayer(
    Effect.gen(function* () {
      const service = yield* CodeQualityService.CodeQualityService;
      return wsHandlers(service, actorFromSession(session));
    }),
  );
