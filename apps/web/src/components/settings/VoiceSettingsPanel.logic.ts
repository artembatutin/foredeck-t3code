import type { EnvironmentSpeechStatus } from "@t3tools/contracts/speech";

export type SpeechModelsRow = "none" | "loading" | "failed" | "unsupported" | "models";

export function speechModelsRow(input: {
  readonly connected: boolean;
  readonly status: EnvironmentSpeechStatus | null;
  readonly loadFailed: boolean;
}): SpeechModelsRow {
  if (!input.connected) return "none";
  if (input.status) return input.status.supported ? "models" : "unsupported";
  return input.loadFailed ? "failed" : "loading";
}
