import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type * as Cause from "effect/Cause";

/** What a failed run action's toast says: the error's sentence, without its class name. */
export function workflowFailureDescription(
  result: { readonly cause: Cause.Cause<unknown> },
  resolve?: Parameters<typeof thrownErrorMessage>[1],
): string {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error
    ? (thrownErrorMessage(error, resolve) ?? error.message)
    : String(error);
}
