import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

// No implementation ships: only the upstream DesktopUpdates, which Foredeck replaces, asks for it.
export class DesktopAlwaysOn extends Context.Service<
  DesktopAlwaysOn,
  {
    /** What the primary backend measured. False until it has two days, or when it cannot answer. */
    readonly isAlwaysOn: () => Effect.Effect<boolean>;
  }
>()("@t3tools/desktop/backend/DesktopAlwaysOn") {}
