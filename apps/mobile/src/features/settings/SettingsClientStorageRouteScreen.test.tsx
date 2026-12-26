/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { Children, atoms, results } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  atoms: { summary: { name: "summary" }, clear: { name: "clear" } },
  results: new Map<unknown, unknown>(),
}));

vi.mock("react-native", () => ({ View: Children }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => results.get(atom),
  useAtomSet: () => () => {},
}));
vi.mock("../../state/client-cache-state", () => ({
  clientCacheSummaryAtom: atoms.summary,
  clearClientCacheAtom: atoms.clear,
}));
vi.mock("../../state/entities", () => ({ useServerConfigs: () => new Map() }));
vi.mock("../../state/use-remote-environment-registry", () => ({
  useSavedRemoteConnections: () => ({ savedConnectionsById: {} }),
}));
vi.mock("../../components/ui/Dialog", () => ({ confirm: vi.fn() }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/EnvironmentMachineSymbol", () => ({ ENVIRONMENT_MACHINE_SYMBOLS: {} }));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));

import { SettingsClientStorageRouteScreen } from "./SettingsClientStorageRouteScreen";

const RED_SENTENCE =
  "Client storage is temporarily unavailable. Try again after restarting the app.";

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
  results.clear();
});

it("says once that the cache summary could not be read", () => {
  results.set(atoms.summary, AsyncResult.fail(new Error("database closed")));
  results.set(atoms.clear, AsyncResult.initial());

  act(() => root.render(<SettingsClientStorageRouteScreen />));

  expect(container.textContent).toContain("Storage unavailable");
  expect(container.textContent).not.toContain(RED_SENTENCE);
});

it("says a failed clear under the caches it listed", () => {
  results.set(
    atoms.summary,
    AsyncResult.success({
      recordCount: 3,
      payloadBytes: 2048,
      environments: [
        { environmentId: "environment-1", recordCount: 3, payloadBytes: 2048, kinds: {} },
      ],
    }),
  );
  results.set(atoms.clear, AsyncResult.fail(new Error("clear failed")));

  act(() => root.render(<SettingsClientStorageRouteScreen />));

  expect(container.textContent).toContain("environment-1");
  expect(container.textContent).not.toContain("Storage unavailable");
  expect(container.textContent).toContain(RED_SENTENCE);
});
