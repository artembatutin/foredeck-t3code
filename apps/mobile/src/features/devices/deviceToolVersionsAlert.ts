import {
  deviceToolUpdateOwnership,
  deviceToolUpdatePolicy,
  deviceToolVersionLabels,
} from "@t3tools/client-runtime/state/device";
import type { DeviceServiceState } from "@t3tools/contracts";
import type { M } from "gt-react-native";

export function deviceToolVersionsAlert(
  state: DeviceServiceState | null | undefined,
  hostId: string | undefined,
  resolve: M,
  checkFailure?: string,
) {
  const host = state?.hosts.find((candidate) => candidate.id === hostId);
  const detail =
    checkFailure ?? host?.toolInspectionError ?? state?.hostStatuses[hostId ?? ""]?.detail ?? "";
  return {
    message:
      resolve(deviceToolUpdateOwnership) +
      "\n\n" +
      deviceToolUpdatePolicy(host?.tools, resolve) +
      "\n\n" +
      deviceToolVersionLabels(host?.tools, resolve).join("\n") +
      "\n" +
      detail,
    canCheck: state?.supportsToolInspection === true,
  };
}
