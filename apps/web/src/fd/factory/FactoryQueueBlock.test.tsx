import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  FACTORY_AUTOPILOT_LABEL,
  FACTORY_NEEDS_OWNER_LABEL,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { Schema } from "effect";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  return { ...gt, useMessages: () => gt.mFallback };
});

const host = vi.hoisted(() => ({ settings: null as unknown }));

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) => ({
    data: query === "settings" ? host.settings : null,
  }),
}));
vi.mock("./state", () => ({
  factoryEnvironment: { settings: () => "settings", nextStatus: () => "nextStatus" },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../work-management", () => ({
  useWorkWritable: () => true,
  workCommands: { updateItem: "updateItem" },
}));
vi.mock("./FactorySettingsLink", () => ({
  FactorySettingsLink: () => <a>Open Factory settings</a>,
}));

import { FactoryQueueBlock } from "./FactoryQueueBlock";

const decode = Schema.decodeUnknownSync(FactoryProjectSettings);
const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-aaaaaa"),
};

let renderer: ReactTestRenderer | undefined;

const render = (labels: ReadonlyArray<string>) => {
  act(() => {
    renderer = create(
      <FactoryQueueBlock
        environmentId={EnvironmentId.make("env-a")}
        projectId={ProjectId.make("project-a")}
        item={{ ref, status: "todo", labels: [...labels] }}
        deliveries={[]}
      />,
    );
  });
  return renderer!;
};

const text = (tree: ReactTestRenderer) =>
  tree.root
    .findAll((node) => typeof node.type === "string")
    .flatMap((node) => node.children.filter((child) => typeof child === "string"))
    .join(" ");

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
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
