/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  FACTORY_AUTOPILOT_LABEL,
  FACTORY_NEEDS_OWNER_LABEL,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const host = vi.hoisted(() => ({
  settings: null as unknown,
  // What the server holds; the settings query reads it on refresh.
  served: null as unknown,
  listeners: new Set<() => void>(),
  startPermitted: true,
  settingsWritable: true,
  start: (async () => null) as (target: unknown) => Promise<unknown>,
  save: (async () => ({ _tag: "Success", value: {} })) as (input: unknown) => Promise<unknown>,
  upNext: [] as unknown[],
}));
const setSettings = vi.hoisted(() => ({ permissionAtom: () => "setSettingsPermission" }));
const refresh = () => {
  host.settings = host.served;
  for (const listener of host.listeners) listener();
};

vi.mock("gt-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gt-react-native")>()),
  useGT: () => (strings: unknown) => (Array.isArray(strings) ? strings.join("") : String(strings)),
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button aria-label={label} onClick={onPress} />
  ),
}));
vi.mock("../../components/ui/ErrorBanner", () => ({
  ErrorBanner: ({ message }: { message: string }) => <p role="alert">{message}</p>,
}));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({ label, description }: { label: string; description: string }) => (
    <button aria-label={label}>{description}</button>
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../../state/query", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useEnvironmentQuery: (query: unknown) => {
      const settings = useSyncExternalStore(
        (listener) => {
          host.listeners.add(listener);
          return () => host.listeners.delete(listener);
        },
        () => host.settings,
      );
      return { data: query === "settings" ? settings : null, refresh };
    },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === "readSettings"
      ? async () => ({ _tag: "Success", value: host.served })
      : command === setSettings
        ? (input: unknown) => host.save(input)
        : vi.fn(),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) =>
    atom === "setSettingsPermission" ? host.settingsWritable : atom === "upNext" ? host.upNext : [],
}));
vi.mock("../../state/entities", () => ({ useProject: () => ({ title: "Site" }) }));
vi.mock("./useFactoryDeliver", () => ({
  useFactoryDeliverState: () => ({
    destination: {
      supported: true,
      planning: false,
      connected: true,
      startPermitted: host.startPermitted,
      deliveries: [],
      started: [],
    },
  }),
  useFactoryStart: () => (target: unknown) => host.start(target),
}));
vi.mock("./confirmNeedsOwner", () => ({ confirmFactoryDeliver: async () => true }));
vi.mock("../work-management", () => ({
  useWorkWritable: () => true,
  workCommands: { updateItem: "updateItem" },
}));
vi.mock("./Control", () => ({
  SectionTitle: ({ children }: { children?: ReactNode }) => <h3>{children}</h3>,
}));
vi.mock("./state", () => ({
  factoryEnvironment: {
    settings: () => "settings",
    nextStatus: () => "nextStatus",
    readSettings: "readSettings",
    setSettings,
  },
  factoryUpNextAtom: (projects: ReadonlyArray<unknown>) => (projects.length > 0 ? "upNext" : []),
}));

import { FactoryQueueBlock } from "./FactoryQueueBlock";

const decode = Schema.decodeUnknownSync(FactoryProjectSettings);
const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-aaaaaa"),
};

let root: Root;
let container: HTMLElement;

const render = (
  labels: ReadonlyArray<string>,
  drawn: { standalone: boolean; cardOffersStart?: boolean } = { standalone: true },
) => {
  host.served = host.settings;
  act(() =>
    root.render(
      <FactoryQueueBlock
        environmentId={environmentId}
        projectId={projectId}
        item={{
          ref,
          status: "todo",
          labels: [...labels],
          capabilities: { fields: ["labels"] } as never,
        }}
        deliveries={[]}
        {...drawn}
      />,
    ),
  );
};
const press = async (label: string) => {
  const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (button === null) throw new Error(`no ${label} button`);
  await act(async () => {
    button.click();
  });
};
const buttons = () =>
  [...container.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  host.startPermitted = true;
  host.settingsWritable = true;
  host.start = async () => null;
  host.save = async () => ({ _tag: "Success", value: {} });
  host.upNext = [];
});

describe("Factory's queue block on the mobile item screen while Start is You", () => {
  it("shows nothing for an item that is not queued", () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    render(["backend"]);
    expect(container.textContent).toBe("");
    expect(buttons()).toEqual([]);
  });

  it("says a queued item does not start and offers Deliver now, Turn on automatic start and Remove from queue", () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    host.upNext = [{ projectId, rows: [{}, {}], more: false }];
    render(["backend", FACTORY_AUTOPILOT_LABEL]);
    expect(container.textContent).toContain(
      "Queued, but automatic start is off, so it does not start.",
    );
    expect(buttons()).toEqual(["Deliver now", "Turn on automatic start", "Remove from queue"]);
    expect(container.textContent).toContain(
      "Factory then starts all 2 queued items of Site by itself.",
    );
  });

  it("leaves Deliver now to the card under an ended delivery that offers the start, keeping the rest", () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    render(["backend", FACTORY_AUTOPILOT_LABEL], { standalone: false, cardOffersStart: true });
    expect(container.textContent).toContain(
      "Queued, but automatic start is off, so it does not start.",
    );
    expect(buttons()).toEqual(["Turn on automatic start", "Remove from queue"]);
  });

  it("keeps Deliver now for an item never delivered, its only control to start it", () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    render(["backend", FACTORY_AUTOPILOT_LABEL], { standalone: true });
    expect(buttons()).toEqual(["Deliver now", "Turn on automatic start", "Remove from queue"]);
  });

  it("Deliver now starts this item, and shows why a start was refused", async () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    const start = vi.fn(async () => ({
      message: "Factory is delivering as many items as it may.",
      needsSetup: false,
    }));
    host.start = start;
    render([FACTORY_AUTOPILOT_LABEL]);
    await press("Deliver now");
    expect(start).toHaveBeenCalledWith({ environmentId, projectId, itemRef: ref });
    expect(container.textContent).toContain("Factory is delivering as many items as it may.");
  });

  it("Turn on automatic start saves the setting, after which the block shows the queued line", async () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    const before = host.settings as FactoryProjectSettings;
    const save = vi.fn(async (input: { input: { settings: FactoryProjectSettings } }) => {
      host.served = input.input.settings;
      return { _tag: "Success", value: input.input.settings };
    });
    host.save = save as never;
    render([FACTORY_AUTOPILOT_LABEL]);
    await press("Turn on automatic start");
    expect(save.mock.calls[0]![0].input.settings).toEqual({
      ...before,
      pipeline: { ...before.pipeline, start: "automatic" },
    });
    expect(container.textContent).not.toContain("automatic start is off");
    expect(container.textContent).toContain("Queued.");
    expect(buttons()).toEqual(["Remove from queue"]);
  });

  it("says why turning on automatic start failed", async () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    host.save = async () => ({
      _tag: "Failure",
      cause: Cause.fail({
        _tag: "FactoryError",
        reason: "invalid",
        message: "Saving was refused.",
      }),
    });
    render([FACTORY_AUTOPILOT_LABEL]);
    await press("Turn on automatic start");
    expect(container.textContent).toContain("Saving was refused.");
    expect(container.textContent).toContain("automatic start is off");
  });

  it("leaves out Deliver now without the permission to start, and the setting without the one to save", () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    host.startPermitted = false;
    host.settingsWritable = false;
    render([FACTORY_AUTOPILOT_LABEL]);
    expect(buttons()).toEqual(["Remove from queue"]);
  });
});

describe("Factory's queue block on the mobile item screen with no stored settings", () => {
  it("shows the queue line for a todo item", () => {
    host.settings = decode({});
    render(["backend"]);
    expect(container.textContent).toContain(
      "Factory starts it when a delivery slot is free, highest priority first.",
    );
  });
});

describe("Factory's queue block on the mobile item screen while Start is automatic", () => {
  it("says a queued item waiting on its owner starts only once they remove the label", () => {
    host.settings = decode({ pipeline: { start: "automatic" } });
    render([FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL]);
    expect(container.textContent).toContain(
      "Queued, but it waits on you. Factory starts it once you remove needs-owner.",
    );
  });
});
