import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { Children, notifications } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  notifications: {
    getPermissionsAsync: vi.fn(async () => ({ granted: true, canAskAgain: true })),
    requestPermissionsAsync: vi.fn(async () => ({ granted: true, canAskAgain: true })),
    getDevicePushTokenAsync: vi.fn(async () => ({ type: "ios", data: "device-push-token" })),
  },
}));

vi.mock("react-native", () => ({
  View: Children,
  Linking: { openSettings: vi.fn() },
  Platform: { OS: "ios" },
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
// A build that still carries the relay and account keys an upstream build would have.
vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {
        relay: { url: "https://relay.example.test" },
        clerk: { publishableKey: "pk_test_example", jwtTemplate: "relay" },
      },
    },
  },
}));
vi.mock("expo-notifications", () => notifications);
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("./components/SettingsRow", () => ({
  SettingsRow: ({ label, onPress }: { label: string; onPress?: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("./components/SettingsSwitchRow", () => ({
  SettingsSwitchRow: ({
    label,
    onValueChange,
  }: {
    label: string;
    onValueChange: (value: boolean) => void;
  }) => <input type="checkbox" aria-label={label} onChange={() => onValueChange(true)} />,
}));

import { SettingsNotificationsRouteScreen } from "./SettingsNotificationsRouteScreen";

let container: HTMLDivElement;
let root: Root;
const fetchSpy = vi.fn(async () => new Response("{}"));

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetchSpy);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("turning on notifications registers nothing with a relay", async () => {
  act(() => root.render(<SettingsNotificationsRouteScreen />));

  // Turn on everything the page offers, as a user enabling notifications would.
  for (const control of container.querySelectorAll<HTMLElement>("input, button")) {
    await act(async () => control.click());
  }

  expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
  expect(container.textContent).toContain("no alerts while it is closed");
  expect(container.textContent).toContain("waiting for your approval or input");
  expect(notifications.getDevicePushTokenAsync).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
});
