import { EnvironmentHttpApi, EnvironmentHttpForbiddenError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

const NO_CONNECT_MESSAGE = "This server has no T3 Connect. Pair devices directly instead.";

const refuse = () =>
  Effect.fail(new EnvironmentHttpForbiddenError({ message: NO_CONNECT_MESSAGE }));

/**
 * Foredeck has no T3 Connect relay, tunnel or account sign-in. The `connect` group stays in the
 * shared contract for upstream's relay, so this server answers every route in it with a refusal.
 */
export const layer = HttpApiBuilder.group(EnvironmentHttpApi, "connect", (handlers) =>
  Effect.succeed(
    handlers
      .handle("linkProof", refuse)
      .handle("relayConfig", refuse)
      .handle("linkState", refuse)
      .handle("checkReachability", refuse)
      .handle("unlink", refuse)
      .handle("preferences", refuse)
      .handle("liveActivityPreference", refuse)
      .handle("health", refuse)
      .handle("t3MintCredential", refuse),
  ),
);
