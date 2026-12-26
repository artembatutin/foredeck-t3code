import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

/** A fake thread effects' answer to a start's model check: the project names a model. */
export const requireRoleModel = () =>
  Effect.succeed({ instanceId: ProviderInstanceId.make("fake"), model: "fake-model" });
