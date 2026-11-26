import {
  MULTIREPO_PROTOCOL_VERSION,
  type RuntimeMode,
  type ServerProvider,
} from "@t3tools/contracts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

export function repositoryExecutionBlockReason(
  input: {
    readonly isMultiRepository: boolean;
    readonly serverProtocolVersion: number | undefined;
    readonly provider:
      | Pick<ServerProvider, "driver" | "displayName" | "multiRepository">
      | null
      | undefined;
    readonly runtimeMode: RuntimeMode;
  },
  resolve: MFunctionType = mFallback,
): string | null {
  if (!input.isMultiRepository) return null;
  if (input.serverProtocolVersion !== MULTIREPO_PROTOCOL_VERSION)
    return resolve(msg("Update this server before running a multi-repository conversation."));
  if (input.provider?.multiRepository?.runtimeModes.includes(input.runtimeMode)) return null;
  const name = input.provider?.displayName ?? input.provider?.driver;
  return name === undefined
    ? resolve(
        msg(
          "The selected provider cannot use multiple repositories in this permission mode. Choose a supported provider or mode.",
        ),
      )
    : resolve(
        msg(
          "{name} cannot use multiple repositories in this permission mode. Choose a supported provider or mode.",
          { name },
        ),
      );
}
