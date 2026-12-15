import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { Children } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock("react-native", () => ({ View: Children }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-application", () => ({ nativeBuildVersion: "1" }));
// A build with a relay URL is the one that used to offer crash reports.
vi.mock("expo-constants", () => ({
  default: { expoConfig: { version: "1.0.0", extra: { relay: { url: "https://relay.test" } } } },
}));
vi.mock("expo-updates", () => ({ isEnabled: false, readLogEntriesAsync: async () => [] }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => AsyncResult.success({ status: "unavailable" }),
}));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: {},
  saveMobilePreferences: {},
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../lib/copyTextWithHaptic", () => ({ tryCopyTextWithHaptic: vi.fn() }));
vi.mock("../observability/ConnectionTracesSwitch", () => ({
  ConnectionTracesSwitch: () => null,
  connectionTracesAvailable: false,
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock("../settings/components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ title, children }: { title: string; children?: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("../settings/components/SettingsRow", () => ({
  SettingsRow: ({ label }: { label: string }) => <a>{label}</a>,
}));
vi.mock("../settings/components/SettingsSwitchRow", () => ({
  SettingsSwitchRow: ({ label }: { label: string }) => <input type="checkbox" aria-label={label} />,
}));

import { SettingsAboutRouteScreen } from "../settings/SettingsAboutRouteScreen";
import { SettingsDiagnosticsRouteScreen } from "./SettingsDiagnosticsRouteScreen";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("offers no crash report switch and no startup crash log", async () => {
  await act(async () => {
    root.render(<SettingsDiagnosticsRouteScreen />);
  });

  // Startup crash records came from expo-updates, which is off in every build.
  expect(container.querySelector('section[aria-label="Startup crashes"]')).toBeNull();
  expect(container.textContent).not.toContain("Crash log unavailable");
  expect(container.textContent).not.toContain("Copy crash report");
  expect(container.querySelector('section[aria-label="Crash reports"]')).toBeNull();
  expect(container.querySelector('input[aria-label="Send crash reports"]')).toBeNull();
  expect(container.textContent).not.toContain("T3 Code team");
});

it("leaves Diagnostics out of About in a build with nothing to diagnose", async () => {
  await act(async () => {
    root.render(<SettingsAboutRouteScreen />);
  });

  expect(container.textContent).toContain("Open source licenses");
  expect(container.textContent).not.toContain("Diagnostics");
});
