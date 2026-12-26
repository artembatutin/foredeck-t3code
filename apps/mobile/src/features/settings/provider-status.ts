import type { ServerProvider } from "@t3tools/contracts";

export type ViewOnlyProviderStatus = "turnedOff" | "signedIn" | "notInstalled" | "notSignedIn";

/** The status a session that can view but not manage providers sees, from the provider alone. */
export function viewOnlyProviderStatus(
  provider: Pick<ServerProvider, "enabled" | "installed" | "auth">,
): ViewOnlyProviderStatus {
  if (!provider.enabled) return "turnedOff";
  if (provider.auth.status === "authenticated") return "signedIn";
  if (!provider.installed) return "notInstalled";
  return "notSignedIn";
}
