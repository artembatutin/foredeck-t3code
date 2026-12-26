/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { factoryFleet, type FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { type FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";
import type * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ReactNode, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";

const data = vi.hoisted(() => ({
  environmentId: "env-1",
  author: "factory-thread:d1:1",
  reviewer: "factory-thread:d1:2",
}));

// Native views as the browser elements a press and a screen reader act on.
vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    accessibilityLabel,
    accessibilityState,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel: string;
    accessibilityState?: { expanded?: boolean; selected?: boolean };
    onPress?: () => void;
  }) => (
    <button
      aria-label={accessibilityLabel}
      aria-expanded={accessibilityState?.expanded}
      aria-current={accessibilityState?.selected ? "true" : undefined}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  // The testing entry renders the English source with no provider and no React.
  const sourceGT = await gt.getGT();
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource };
});
vi.mock("../../state/entities", () => ({ useThreadShell: () => null }));
// One connected environment serving Factory, with one active delivery: an author and its reviewer.
vi.mock("../../state/workspace", async () => {
  const { Atom: AtomModule } = await import("effect/reactivity");
  return {
    workspaceConnections: {
      environmentsAtom: AtomModule.make([
        { environmentId: data.environmentId, connectionState: "connected" },
      ]),
    },
  };
});
vi.mock("./state", async () => {
  const reactivity = await import("effect/reactivity");
  const supported = reactivity.Atom.make(true);
  const active = reactivity.Atom.make(
    reactivity.AsyncResult.success({ deliveries: [] as ReadonlyArray<unknown> }),
  );
  return {
    activeDeliveries: active,
    factoryFleetRowsAtom: reactivity.Atom.make<ReadonlyArray<unknown>>([]),
    factoryEnvironment: {
      supported: () => supported,
      deliveries: () => active,
      endedDelivery: () => reactivity.Atom.make(reactivity.AsyncResult.initial()),
    },
  };
});
vi.mock("../../state/threads", async () => {
  const reactivity = await import("effect/reactivity");
  const index = reactivity.Atom.make(new Map());
  return {
    threadIndex: index,
    environmentThreadShells: {
      environmentThreadIndexAtom: () => index,
      hiddenThreadKeysAtom: reactivity.Atom.make(new Set()),
    },
  };
});

const { FactoryThreadGroupRows, useFactoryThreadSignal } = await import("./FactoryThreadGroup");
const { FactoryOpenThreadContext, useFactoryGroupedThreadLabels } = await import("./threadGroups");
const { activeDeliveries, factoryFleetRowsAtom } = (await import("./state")) as unknown as {
  activeDeliveries: Atom.Writable<AsyncResult.AsyncResult<{ deliveries: ReadonlyArray<unknown> }>>;
  factoryFleetRowsAtom: Atom.Writable<ReadonlyArray<FactoryFleetRow>>;
};
const { threadIndex } = (await import("../../state/threads")) as unknown as {
  threadIndex: Atom.Writable<ReadonlyMap<ThreadId, unknown>>;
};

const ENV = EnvironmentId.make(data.environmentId);
const AUTHOR = ThreadId.make(data.author);
const REVIEWER = ThreadId.make(data.reviewer);
const LABEL = "Reviewer";

let root: Root;
let container: HTMLDivElement;
let registry: AtomRegistry.AtomRegistry;

const delivery = (overrides: Partial<FactoryDelivery> = {}): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make("d1"),
  projectId: ProjectId.make("p1"),
  itemRef: {
    sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
    itemId: WorkItemId.make("fd-1"),
  },
  childIds: [],
  status: "running",
  rounds: { fix: 0, review: 0 },
  threads: { author: AUTHOR, reviewer: REVIEWER },
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-12-05T09:00:00.000Z",
  updatedAt: "2026-12-05T09:00:00.000Z",
  ...overrides,
});

const fleet = (deliveries: ReadonlyArray<FactoryDelivery>) =>
  registry.set(
    factoryFleetRowsAtom,
    factoryFleet([{ environmentId: ENV, supported: true, deliveries }]),
  );

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  registry = AtomRegistry.make();
  registry.set(activeDeliveries, AsyncResult.success({ deliveries: [delivery()] }));
  registry.set(
    threadIndex,
    // What the grouping reads of a shell.
    new Map(
      [AUTHOR, REVIEWER].map(
        (id) =>
          [
            id,
            {
              id,
              archivedAt: null,
              pendingRuntimeRequest: null,
              createdAt: DateTime.makeUnsafe("2026-12-05T09:00:00.000Z"),
            },
          ] as const,
      ),
    ),
  );
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
});

function render(node: ReactNode, openThreadKey: string | null = null) {
  act(() =>
    root.render(
      <RegistryContext value={registry}>
        <FactoryOpenThreadContext value={openThreadKey}>{node}</FactoryOpenThreadContext>
      </RegistryContext>,
    ),
  );
}

const disclosure = () => container.querySelector("button[aria-expanded]");

describe("the mobile thread list's Factory group", () => {
  it("counts its threads, is closed until opened, and is held open while its thread is open beside the list", () => {
    render(<FactoryThreadGroupRows environmentId={ENV} threadId={AUTHOR} onSelect={vi.fn()} />);
    expect(disclosure()?.getAttribute("aria-expanded")).toBe("false");
    expect(disclosure()?.textContent).toBe("1 thread");
    expect(disclosure()?.getAttribute("aria-label")).toBe("Show 1 thread under this delivery");
    expect(container.textContent).not.toContain(LABEL);

    act(() => (disclosure() as HTMLButtonElement).click());
    expect(disclosure()?.getAttribute("aria-label")).toBe("Hide 1 thread under this delivery");
    expect(container.textContent).toContain(LABEL);
    act(() => (disclosure() as HTMLButtonElement).click());
    expect(container.textContent).not.toContain(LABEL);

    render(
      <FactoryThreadGroupRows environmentId={ENV} threadId={AUTHOR} onSelect={vi.fn()} />,
      `${ENV}:${REVIEWER}`,
    );
    expect(disclosure()?.getAttribute("aria-expanded")).toBe("true");
    expect(
      container.querySelector(`button[aria-label="${LABEL}"]`)?.getAttribute("aria-current"),
    ).toBe("true");
  });

  it("is held open by the thread the native primary column shows", () => {
    render(
      <NativePrimaryColumnContext
        value={{
          presented: true,
          selectedThreadKey: `${ENV}:${REVIEWER}`,
          selectedPullRequestKey: null,
        }}
      >
        <FactoryThreadGroupRows environmentId={ENV} threadId={AUTHOR} onSelect={vi.fn()} />
      </NativePrimaryColumnContext>,
    );
    expect(disclosure()?.getAttribute("aria-expanded")).toBe("true");
  });

  it("labels a grouped thread under its own row and in the palette, where search lists it", () => {
    render(<FactoryThreadGroupRows environmentId={ENV} threadId={REVIEWER} onSelect={vi.fn()} />);
    expect(container.textContent).toBe(LABEL);

    let labelOf:
      | ((ref: { environmentId: EnvironmentId; threadId: ThreadId }) => string | null)
      | undefined;
    function Probe() {
      const next = useFactoryGroupedThreadLabels();
      useLayoutEffect(() => {
        labelOf = next;
      });
      return null;
    }
    render(<Probe />);
    expect(labelOf?.({ environmentId: ENV, threadId: REVIEWER })).toBe(LABEL);
    expect(labelOf?.({ environmentId: ENV, threadId: AUTHOR })).toBeNull();
  });

  it("reads its delivery's word for a thread: the stage while it runs, Blocked once it waits on the owner", () => {
    let signal: unknown;
    function Probe({ threadId }: { readonly threadId: ThreadId }) {
      const next = useFactoryThreadSignal(ENV, threadId);
      useLayoutEffect(() => {
        signal = next;
      });
      return null;
    }
    fleet([delivery({ stage: { name: "review", kind: "agent" } })]);
    render(<Probe threadId={AUTHOR} />);
    expect(signal).toEqual({ word: "Review", tone: "idle" });
    render(<Probe threadId={REVIEWER} />);
    expect(signal).toBeNull();

    act(() => fleet([delivery({ status: "blocked", stage: { name: "verify", kind: "command" } })]));
    render(<Probe threadId={AUTHOR} />);
    expect(signal).toEqual({ word: "Blocked", tone: "yours" });

    act(() => fleet([]));
    expect(signal).toBeNull();
  });
});
