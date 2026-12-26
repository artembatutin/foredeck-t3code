import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { isLostTransportCause } from "@t3tools/client-runtime/rpc";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { OrchestrationV2ForceStopThreadResult } from "@t3tools/contracts/orchestrationV2";
import { msg, part, plural } from "gt-react-native";

import type { M } from "gt-react-native";
import { ENVIRONMENT_REQUEST_INTERRUPTED } from "../../state/query";

export interface ForceStopAlert {
  readonly title: string;
  readonly message?: string;
}

/** What a Force stop tells the user, on the thread screen and the machine warning alike. */
export function forceStopAlert(
  result: AtomCommandResult<OrchestrationV2ForceStopThreadResult, unknown>,
  m: M,
): ForceStopAlert | null {
  if (result._tag === "Failure") {
    if (isAtomCommandInterrupted(result)) return null;
    const title = m(msg("Could not force stop the agent"));
    const message = isLostTransportCause(result.cause)
      ? m(ENVIRONMENT_REQUEST_INTERRUPTED)
      : errorDisplayMessage(squashAtomCommandFailure(result), m);
    return message === null ? { title } : { title, message };
  }
  if (result.value.outcome === "releasing") {
    return { title: m(msg("Turn stopped; the agent is still shutting down")) };
  }
  if (result.value.outcome !== "shared") return null;
  const others = result.value.sharedWithThreadIds.length;
  return {
    title: m(msg("Turn stopped; the agent process kept running")),
    message: m(
      msg`${plural(
        { count: others },
        {
          "=0": "It is shared with other working threads. Stop those to free it.",
          one: part`It is shared with ${{ count: others }} working thread. Stop that thread to free it.`,
          other: part`It is shared with ${{ count: others }} working threads. Stop those to free it.`,
        },
      )}`,
    ),
  };
}
