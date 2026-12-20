import type { AssignmentAction } from "@t3tools/client-runtime/fd/assistant";
import {
  type AtomCommandResult,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";

const ACTION_FAILURES: Record<AssignmentAction, string> = {
  stop: msg("Could not stop this assignment. Check the connection and try again."),
  resume: msg("Could not resume this assignment. Check the connection and try again."),
  retry: msg("Could not retry this assignment. Check the connection and try again."),
  cancel: msg("Could not cancel this assignment. Check the connection and try again."),
};

/** The banner for a failed control: the server's own reason, else the action's general sentence. */
export function assignmentActionError(
  action: AssignmentAction,
  result: AtomCommandResult<unknown, unknown>,
): string {
  if (result._tag === "Failure" && !isAtomCommandOutcomeUnknown(result)) {
    const failure = squashAtomCommandFailure(result);
    if (failure instanceof Error && failure.message.trim() !== "") return failure.message;
  }
  return m(ACTION_FAILURES[action]);
}
