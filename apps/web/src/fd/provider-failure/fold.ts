import type { OrchestrationV2ProviderFailureClass } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";

/**
 * Whether a thread's failure is the visible provider outage seen from the thread, so one banner
 * can carry both. Usage limits and local errors keep their own banner and actions.
 */
export function threadErrorFoldsIntoProviderStatus(input: {
  readonly providerStatus: Pick<ServerProvider, "status"> | null;
  readonly threadError: string | null;
  readonly threadErrorClass: OrchestrationV2ProviderFailureClass | null;
  readonly threadErrorCode: string | null;
}): boolean {
  return (
    input.providerStatus?.status === "error" &&
    input.threadError !== null &&
    input.threadErrorCode === null &&
    (input.threadErrorClass === "provider_error" ||
      input.threadErrorClass === "transport_error" ||
      input.threadErrorClass === "unknown")
  );
}
