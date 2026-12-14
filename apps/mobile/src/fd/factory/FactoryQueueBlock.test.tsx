import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  FACTORY_AUTOPILOT_LABEL,
  FACTORY_NEEDS_OWNER_LABEL,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { Schema } from "effect";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const host = vi.hoisted(() => ({
  settings: null as unknown,
  navigate: vi.fn(),
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: host.navigate }),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button aria-label={label} onClick={onPress} />
  ),
}));
vi.mock("../../components/ui/ErrorBanner", () => ({ ErrorBanner: () => null }));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({ label, description }: { label: string; description: string }) => (
    <button aria-label={label}>{description}</button>
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) => ({
    data: query === "settings" ? host.settings : null,
  }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../work-management", () => ({
  useWorkWritable: () => true,
  workCommands: { updateItem: "updateItem" },
}));
vi.mock("./Control", () => ({
  SectionTitle: ({ children }: { children?: ReactNode }) => <h3>{children}</h3>,
}));
vi.mock("./state", () => ({
  factoryEnvironment: { settings: () => "settings", nextStatus: () => "nextStatus" },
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

const render = (labels: ReadonlyArray<string>) =>
  act(() =>
    root.render(
      <FactoryQueueBlock
        environmentId={environmentId}
        projectId={projectId}
        item={{ ref, status: "todo", labels: [...labels] }}
        deliveries={[]}
        standalone
      />,
    ),
  );
const buttons = () =>
  [...container.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  host.navigate.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Factory's queue block on the mobile item screen while Start is You", () => {
  it("shows nothing for an item that is not queued", () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    render(["backend"]);
    expect(container.textContent).toBe("");
    expect(buttons()).toEqual([]);
  });

  it("says a queued item does not start and opens the Factory settings", () => {
    host.settings = decode({ pipeline: { start: "owner" } });
    render(["backend", FACTORY_AUTOPILOT_LABEL]);
    expect(container.textContent).toContain(
      "Queued, but automatic start is off, so it does not start.",
    );
    expect(buttons()).toEqual(["Open Factory settings"]);
    act(() => container.querySelector("button")?.click());
    expect(host.navigate).toHaveBeenCalledWith("FactorySettings", { environmentId, projectId });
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
