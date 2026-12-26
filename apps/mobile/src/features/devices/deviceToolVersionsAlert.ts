import {
  deviceToolUpdateOwnership,
  deviceToolUpdatePolicy,
  deviceToolVersionLabels,
} from "@t3tools/client-runtime/state/device";
import type { DeviceServiceState } from "@t3tools/contracts/device";
import type * as Cause from "effect/Cause";
import type { M } from "gt-react-native";

import { formatEnvironmentQueryError } from "../../state/query";

export function deviceToolVersionsAlert(
  state: DeviceServiceState | null | undefined,
  hostId: string | undefined,
  resolve: M,
  checkFailure?: Cause.Cause<unknown>,
) {
  const host = state?.hosts.find((candidate) => candidate.id === hostId);
  const detail =
    (checkFailure && formatEnvironmentQueryError(checkFailure, resolve)) ??
    host?.toolInspectionError ??
    state?.hostStatuses[hostId ?? ""]?.detail ??
    "";
  return {
    message:
      resolve(deviceToolUpdateOwnership) +
      "\n\n" +
      (host?.tools ? deviceToolUpdatePolicy(host.tools, resolve) + "\n\n" : "") +
      deviceToolVersionLabels(host?.tools, resolve).join("\n") +
      "\n" +
      detail,
    canCheck: state?.supportsToolInspection === true,
  };
}
