import { msg } from "gt-react";
import type { MessageResolver } from "../i18n/messages";

export function resolveWorktreeUnavailableReason(input: {
  readonly callerReason: string | undefined;
  readonly canOperateThread: boolean;
  readonly resolve: MessageResolver;
}): string | null {
  if (input.callerReason) return input.callerReason;
  if (!input.canOperateThread) {
    return input.resolve(msg("This connection cannot change threads."));
  }
  return null;
}
