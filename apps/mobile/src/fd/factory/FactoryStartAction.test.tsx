/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type AlertButton = { text: string; onPress?: () => void };
const alerts = vi.hoisted(() => ({
  shown: [] as Array<{ title: string; buttons: ReadonlyArray<AlertButton> }>,
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Alert: {
    alert: (title: string, _message: unknown, buttons: ReadonlyArray<AlertButton>) =>
      alerts.shown.push({ title, buttons }),
  },
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => (atom === "providers" ? [] : true),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label }: { label: string }) => <button aria-label={label} />,
}));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button aria-label={label} onClick={onPress} />
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../../components/ui/Notice", () => ({ Notice: () => null }));
vi.mock("../../state/entities", () => ({
  useProject: () => null,
  useServerConfigs: () => new Map(),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: null, refresh: () => undefined }),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { providersValueAtom: () => "providers" },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./FactorySettingsScreen", () => ({
  CommandEditor: () => null,
  CommandRule: () => null,
  RoleEditor: () => null,
}));
vi.mock("./state", () => ({
  factoryEnvironment: {
    settings: () => "settings",
    setSettings: { permissionAtom: () => "write" },
    discoverCommands: { permissionAtom: () => "discover" },
  },
}));
const start = vi.hoisted(() => vi.fn(async (..._args: ReadonlyArray<unknown>) => null));
vi.mock("./useFactoryDeliver", () => ({
  useFactoryDeliverState: () => ({
    destination: {
      supported: true,
      planning: true,
      connected: true,
      startPermitted: true,
      deliveries: [],
      started: [],
    },
  }),
  useFactorySetupRefusal: () => null,
  useFactorySetupStart: () => vi.fn(),
  useFactoryStart: () => start,
}));

import { FactoryStartAction } from "./FactoryStartAction";

const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-aaaaaa"),
};

let root: Root;
let container: HTMLElement;

const render = (kind: "markdown" | "jira", labels?: ReadonlyArray<string>) =>
  act(() =>
    root.render(
      <FactoryStartAction
        environmentId={EnvironmentId.make("env-a")}
        projectId={ProjectId.make("project-a")}
        item={{ ref, kind, ...(labels === undefined ? {} : { labels }) }}
        disabled={false}
        run={async (action) => void (await action())}
      >
        {(body) => body}
      </FactoryStartAction>,
    ),
  );
const buttons = () =>
  [...container.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  start.mockClear();
  alerts.shown.length = 0;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Factory's Deliver in the Start sheet", () => {
  it.each(["markdown", "jira"] as const)(
    "offers Deliver alone for a %s item, with no parent choice",
    (kind) => {
      render(kind);
      expect(buttons()).toEqual(["Deliver"]);
    },
  );

  it("starts the item on its own, naming no kind", async () => {
    render("markdown");
    await act(async () => container.querySelector("button")?.click());
    expect(start.mock.calls).toEqual([
      [{ environmentId: "env-a", projectId: "project-a", itemRef: ref }],
    ]);
  });

  it("asks first for an item waiting on its owner, and starts nothing when declined", async () => {
    render("markdown", [FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL]);
    await act(async () => container.querySelector("button")?.click());
    expect(alerts.shown.map(({ title }) => title)).toEqual([
      "This item waits on you. Deliver anyway?",
    ]);
    expect(start).not.toHaveBeenCalled();
    const answer = (text: string) =>
      act(async () =>
        alerts.shown.at(-1)!.buttons.find((button) => button.text === text)!.onPress!(),
      );
    await answer("Cancel");
    expect(start).not.toHaveBeenCalled();

    await act(async () => container.querySelector("button")?.click());
    await answer("Deliver");
    expect(start.mock.calls).toEqual([
      [{ environmentId: "env-a", projectId: "project-a", itemRef: ref }],
    ]);
  });

  it("asks nothing for an item that does not wait on its owner", async () => {
    render("markdown", [FACTORY_AUTOPILOT_LABEL]);
    await act(async () => container.querySelector("button")?.click());
    expect(alerts.shown).toEqual([]);
    expect(start).toHaveBeenCalledTimes(1);
  });
});
