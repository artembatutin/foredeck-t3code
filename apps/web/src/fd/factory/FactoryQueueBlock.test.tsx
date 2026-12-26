import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  FACTORY_AUTOPILOT_LABEL,
  FACTORY_NEEDS_OWNER_LABEL,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  return {
    ...gt,
    useMessages: () => gt.mSource,
    useGT: () => (strings: TemplateStringsArray) => strings.join(""),
  };
});

const host = vi.hoisted(() => ({
  settings: null as unknown,
  // What the server holds; the settings query reads it on refresh.
  served: null as unknown,
  listeners: new Set<() => void>(),
  startPermitted: true,
  settingsWritable: true,
  start: (async () => null) as (target: unknown) => Promise<unknown>,
  updateItem: (async () => ({ _tag: "Success", value: {} })) as (input: unknown) => unknown,
  save: (async () => ({ _tag: "Success", value: {} })) as (input: unknown) => Promise<unknown>,
  upNext: [] as unknown[],
}));
const refresh = () => {
  host.settings = host.served;
  for (const listener of host.listeners) listener();
};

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
vi.mock("./state", () => ({
  factoryEnvironment: {
    settings: () => "settings",
    nextStatus: () => "nextStatus",
    readSettings: "readSettings",
    setSettings: { permissionAtom: () => "setSettingsPermission" },
  },
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) =>
    atom === "setSettingsPermission" ? host.settingsWritable : undefined,
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === "updateItem"
      ? (input: unknown) => host.updateItem(input)
      : command === "readSettings"
        ? async () => ({ _tag: "Success", value: host.served })
        : (input: unknown) => host.save(input),
}));
vi.mock("../work-management", () => ({
  useWorkWritable: () => true,
  workCommands: { updateItem: "updateItem" },
}));
vi.mock("../../state/entities", () => ({
  useProjects: () => [{ environmentId: "env-a", id: "project-a", title: "Site" }],
}));
vi.mock("./hooks", () => ({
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
  useFactoryUpNext: () => host.upNext,
}));
vi.mock("./confirmNeedsOwner", () => ({ confirmFactoryDeliver: async () => true }));
// A text link renders as a link, any other as a button, so a test sees which one it got.
vi.mock("./FactorySettingsLink", () => ({
  FactorySettingsLink: ({ text }: { text?: boolean }) =>
    text ? <a>Open Factory settings</a> : <button type="button">Open Factory settings</button>,
}));

import { FactoryQueueBlock } from "./FactoryQueueBlock";

const decode = Schema.decodeUnknownSync(FactoryProjectSettings);
const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-aaaaaa"),
};

let renderer: ReactTestRenderer | undefined;

const render = (labels: ReadonlyArray<string>, drawn: { cardOffersStart?: boolean } = {}) => {
  host.served = host.settings;
  act(() => {
    renderer = create(
      <FactoryQueueBlock
        environmentId={EnvironmentId.make("env-a")}
        projectId={ProjectId.make("project-a")}
        item={{
          ref,
          status: "todo",
          labels: [...labels],
          capabilities: { fields: ["labels"] } as never,
        }}
        deliveries={[]}
        {...drawn}
      />,
    );
  });
  return renderer!;
};

const buttons = (tree: ReactTestRenderer) =>
  tree.root
    .findAll((node) => node.type === "button")
    .map((node) =>
      node
        .findAll((child) => typeof child.type === "string")
        .flatMap((child) => child.children.filter((entry) => typeof entry === "string"))
        .join(""),
    );

const press = async (tree: ReactTestRenderer, label: string) => {
  const button = tree.root
    .findAll((node) => node.type === "button")
    .find((node) => node.children.includes(label));
  if (button === undefined) throw new Error(`no ${label} button`);
  await act(async () => {
    await (button.props.onClick as () => Promise<void> | void)();
  });
};

const text = (tree: ReactTestRenderer) =>
  tree.root
    .findAll((node) => typeof node.type === "string")
    .flatMap((node) => node.children.filter((child) => typeof child === "string"))
    .join(" ");

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  host.startPermitted = true;
  host.settingsWritable = true;
  host.start = async () => null;
  host.save = async () => ({ _tag: "Success", value: {} });
  host.upNext = [];
});

describe("FactoryQueueBlock while Start is You", () => {
  it("renders nothing for an item that is not queued", () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    expect(render(["backend"]).toJSON()).toBeNull();
  });

  it("says a queued item does not start and links to the Factory settings", () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    const tree = render(["backend", FACTORY_AUTOPILOT_LABEL]);
    expect(text(tree)).toContain("Queued, but automatic start is off, so it does not start.");
    expect(text(tree)).toContain("Open Factory settings");
  });

  it("offers Deliver now, Turn on automatic start and Remove from queue, and no settings button", () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    host.upNext = [{ projectId: "project-a", rows: [{}, {}, {}], more: false }];
    const tree = render(["backend", FACTORY_AUTOPILOT_LABEL]);
    expect(buttons(tree)).toEqual(["Deliver now", "Turn on automatic start", "Remove from queue"]);
    expect(text(tree)).toContain("Factory then starts all 3 queued items of Site by itself.");
  });

  it("leaves Deliver now to the card under an ended delivery that offers the start, keeping the rest", () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    const tree = render(["backend", FACTORY_AUTOPILOT_LABEL], { cardOffersStart: true });
    expect(text(tree)).toContain("Queued, but automatic start is off, so it does not start.");
    expect(buttons(tree)).toEqual(["Turn on automatic start", "Remove from queue"]);
  });

  it("keeps Deliver now for an item never delivered, its only control to start it", () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    const tree = render(["backend", FACTORY_AUTOPILOT_LABEL], { cardOffersStart: false });
    expect(buttons(tree)).toEqual(["Deliver now", "Turn on automatic start", "Remove from queue"]);
  });

  it("Deliver now starts this item, and shows why a start was refused", async () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    const start = vi.fn(async () => ({
      message: "Factory is delivering as many items as it may.",
      needsSetup: false,
    }));
    host.start = start;
    const tree = render([FACTORY_AUTOPILOT_LABEL]);
    await press(tree, "Deliver now");
    expect(start).toHaveBeenCalledWith({
      environmentId: "env-a",
      projectId: "project-a",
      itemRef: ref,
    });
    expect(text(tree)).toContain("Factory is delivering as many items as it may.");
  });

  it("Turn on automatic start saves the setting, after which the block shows the queued line", async () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    const save = vi.fn(async (input: { input: { settings: FactoryProjectSettings } }) => {
      host.served = input.input.settings;
      return { _tag: "Success", value: input.input.settings };
    });
    host.save = save as never;
    const tree = render([FACTORY_AUTOPILOT_LABEL]);
    await press(tree, "Turn on automatic start");
    const saved = save.mock.calls[0]![0].input.settings;
    const before = host.settings as FactoryProjectSettings;
    expect(saved).toEqual({ ...before, pipeline: { ...before.pipeline, start: "automatic" } });
    expect(text(tree)).not.toContain("automatic start is off");
    expect(text(tree)).toContain("Queued.");
    expect(buttons(tree)).toEqual(["Remove from queue"]);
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
    const tree = render([FACTORY_AUTOPILOT_LABEL]);
    await press(tree, "Turn on automatic start");
    expect(text(tree)).toContain("Saving was refused.");
    expect(text(tree)).toContain("automatic start is off");
  });

  it("leaves out Deliver now without the permission to start, and the setting without the one to save", () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    host.startPermitted = false;
    host.settingsWritable = false;
    const tree = render([FACTORY_AUTOPILOT_LABEL]);
    expect(buttons(tree)).toEqual(["Remove from queue"]);
    expect(text(tree)).not.toContain("queued items of Site");
  });
});

describe("FactoryQueueBlock in a project with no stored settings", () => {
  it("offers to queue a todo item", () => {
    host.settings = decode({});
    const tree = render(["backend"]);
    expect(text(tree)).toContain(
      "Factory starts it when a delivery slot is free, highest priority first.",
    );
    expect(text(tree)).not.toContain("Open Factory settings");
  });
});

describe("FactoryQueueBlock while Start is automatic", () => {
  it("says a queued item waiting on its owner starts only once they remove the label", () => {
    host.settings = decode({ pipeline: { start: "automatic" } });
    const tree = render([FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL]);
    expect(text(tree)).toContain(
      "Queued, but it waits on you. Factory starts it once you remove needs-owner.",
    );
  });

  it("says Queued for a queued item that does not wait on its owner", () => {
    host.settings = decode({ pipeline: { start: "automatic" } });
    const tree = render([FACTORY_AUTOPILOT_LABEL]);
    expect(text(tree)).toContain("Queued.");
    expect(text(tree)).not.toContain("waits on you");
  });
});
