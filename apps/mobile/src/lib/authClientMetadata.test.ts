/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo-device", () => ({
  osVersion: "18.2",
  modelName: "iPhone 16",
  deviceType: 1,
  DeviceType: { UNKNOWN: 0, PHONE: 1, TABLET: 2 },
}));

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import { authClientMetadata } from "./authClientMetadata";

describe("authClientMetadata", () => {
  it("pairs under the Foredeck name", () => {
    expect(authClientMetadata("1.2.3")).toMatchObject({
      label: "Foredeck Mobile",
      deviceType: "mobile",
      os: "iOS",
      osMajorVersion: 18,
      deviceModel: "iPhone 16",
      surface: "mobile",
      appVersion: "1.2.3",
    });
  });
});
