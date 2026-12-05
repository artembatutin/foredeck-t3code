import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as FactoryAutoStart from "../FactoryAutoStart.ts";

/** For the transport tests of everything else: no automatic start has run. */
export const idleAutoStart = FactoryAutoStart.FactoryAutoStart.of({
  start: Effect.void,
  status: () => Effect.succeedNone,
  statusChanges: Stream.make(0),
});
