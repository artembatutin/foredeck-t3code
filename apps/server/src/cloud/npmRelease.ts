import {
  ServerNpmReleaseError,
  type ServerNpmRelease,
  type ServerNpmReleaseInput,
} from "@t3tools/contracts/server";
import { FOREDECK_UPDATES_MESSAGE } from "@t3tools/shared/fd/updates";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class NpmRelease extends Context.Service<
  NpmRelease,
  {
    readonly get: (
      input: ServerNpmReleaseInput,
    ) => Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError>;
  }
>()("t3/cloud/npmRelease") {}

// Foredeck asks npm about no release; a client that still calls server.getNpmRelease gets why.
export const layer = Layer.succeed(
  NpmRelease,
  NpmRelease.of({
    get: Effect.fn("NpmRelease.get")(function* () {
      return yield* new ServerNpmReleaseError({ reason: FOREDECK_UPDATES_MESSAGE });
    }),
  }),
);
