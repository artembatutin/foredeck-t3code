import type { EnvironmentSpeechStatus } from "@t3tools/contracts/speech";
import { expect, it } from "vite-plus/test";

import { speechModelsRow } from "./VoiceSettingsPanel.logic";

const supported: EnvironmentSpeechStatus = {
  supported: true,
  state: "ready",
  modelId: "test" as Extract<EnvironmentSpeechStatus, { supported: true }>["modelId"],
  model: "Test",
  size: 100,
  supportsStreaming: false,
  supportsTranslation: false,
  acceleration: "auto",
  benchmarkTier: "cpu",
  modelUnloadTimeout: "never",
  gpuDevices: [],
};
const unsupported: EnvironmentSpeechStatus = { supported: false, reason: "no runtime" };

it("shows the failure when the first load failed and no status is held", () => {
  expect(speechModelsRow({ connected: true, status: null, loadFailed: true })).toBe("failed");
});

it("shows loading while a connection has no status and no failure", () => {
  expect(speechModelsRow({ connected: true, status: null, loadFailed: false })).toBe("loading");
});

it.each([false, true])("keeps a held status when the last load failed: %s", (loadFailed) => {
  expect(speechModelsRow({ connected: true, status: supported, loadFailed })).toBe("models");
  expect(speechModelsRow({ connected: true, status: unsupported, loadFailed })).toBe("unsupported");
});

it.each([false, true])("shows nothing without a connection, failed: %s", (loadFailed) => {
  expect(speechModelsRow({ connected: false, status: null, loadFailed })).toBe("none");
});
