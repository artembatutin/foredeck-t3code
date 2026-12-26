import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

// No implementation ships: only the upstream DesktopUpdates, which Foredeck replaces, asks for it.
export class DesktopNetworkCost extends Context.Service<
  DesktopNetworkCost,
  {
    /** False when the OS cannot say, so background work runs as it did before. */
    readonly isMetered: () => Effect.Effect<boolean>;
  }
>()("@t3tools/desktop/app/DesktopNetworkCost") {}
