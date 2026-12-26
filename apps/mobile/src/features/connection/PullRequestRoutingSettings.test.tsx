/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Children, atoms, state } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  atoms: { catalog: Symbol("catalog"), permissions: Symbol("permissions") },
  state: { labels: [] as string[], saved: new Map<string, string>(), update: vi.fn() },
}));

vi.mock("react-native", () => ({ View: Children, Pressable: Children }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: symbol) =>
    atom === atoms.catalog
      ? {
          isReady: true,
          entries: new Map(
            state.labels.map((label) => [label, { target: { environmentId: label, label } }]),
          ),
        }
      : state.saved,
}));
vi.mock("@t3tools/client-runtime/connection", () => ({
  connectionCatalogDisplayUrl: () => null,
  pullRequestRoutingConnectionKey: () => "key",
  pullRequestRoutingPermissionFor: (
    entry: { target: { environmentId: string } },
    saved: Map<string, string>,
  ) => saved.get(entry.target.environmentId) ?? "off",
}));
vi.mock("../../connection/catalog", () => ({
  environmentCatalog: {
    catalogValueAtom: atoms.catalog,
    pullRequestRoutingPermissionsValueAtom: atoms.permissions,
    setPullRequestRoutingPermission: {},
  },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.update }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/ListChoiceRow", () => ({ ListChoiceRow: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ title, children }: { title: string; children?: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));

import { PullRequestRoutingSettings } from "./PullRequestRoutingSettings";

function render(labels: string[]) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  state.labels = labels;
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<PullRequestRoutingSettings />));
  return {
    container,
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}

it("renders nothing with no environment", () => {
  using screen = render([]);
  expect(screen.container.innerHTML).toBe("");
});

it("renders nothing with a single environment, which has nothing to route to", () => {
  using screen = render(["Mac"]);
  expect(screen.container.innerHTML).toBe("");
});

it("lists every environment once a second one is in the catalog", () => {
  using screen = render(["Mac", "Linux box"]);
  const text = screen.container.textContent ?? "";
  expect(text).toContain("Pull request routing");
  expect(text).toContain("Mac");
  expect(text).toContain("Linux box");
});

it("keeps a lone environment's saved permission and shows it once a second one is added", () => {
  state.saved = new Map([["Mac", "read"]]);
  try {
    {
      using screen = render(["Mac"]);
      expect(screen.container.innerHTML).toBe("");
    }
    using screen = render(["Mac", "Linux box"]);
    expect(screen.container.textContent).toContain("MacRead PRs");
    expect(state.update).not.toHaveBeenCalled();
  } finally {
    state.saved = new Map();
  }
});
