import type { FactoryThreadGroup } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { cloneElement, type ReactElement, type ReactNode, useSyncExternalStore } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";
import { describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  group: null as FactoryThreadGroup | null,
  chosen: false,
  listeners: new Set<() => void>(),
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mSource,
    T: ({ children }: { children: ReactNode }) => children,
  };
});

// The hover card and tooltips measure the window on mount, which a node test has none of.
vi.mock("../../components/ThreadHoverCard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../components/ThreadHoverCard")>()),
  ThreadHoverCardTrigger: ({
    render,
    children,
  }: {
    readonly render: ReactElement;
    readonly children: ReactNode;
  }) => cloneElement(render, {}, children),
}));
vi.mock("../../components/ui/shared-tooltip", () => ({
  SharedTooltipTrigger: ({
    render,
    label,
    children,
  }: {
    readonly render: ReactElement<{ "data-tooltip"?: ReactNode; children?: ReactNode }>;
    readonly label: ReactNode;
    readonly children?: ReactNode;
  }) => cloneElement(render, { "data-tooltip": label }, children ?? render.props.children),
}));

// The groups atom reads each environment's Factory deliveries; this test holds one group still.
vi.mock("./threadGroups", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./threadGroups")>()),
  useFactoryThreadGroup: (ref: ScopedThreadRef) =>
    state.group !== null && state.group.authorThreadId === ref.threadId ? state.group : null,
  useFactoryThreadGroupOpen: () => {
    const chosen = useSyncExternalStore(
      (listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
      () => state.chosen,
    );
    return {
      open: chosen,
      held: false,
      routeThreadId: null,
      toggle: () => {
        state.chosen = !state.chosen;
        for (const listener of state.listeners) listener();
      },
    };
  },
}));

const { SortableThreadRow } = await import("../../components/sidebar/SidebarThreadRow");
const { DEFAULT_SIDEBAR_ROW_LAYOUT } = await import("../../components/sidebar/sidebarRowLayout");
const { makeThreadFixture } = await import("../../test-fixtures");

const ENV = EnvironmentId.make("environment-local");
const AUTHOR = ThreadId.make("factory-thread:d1:1");
const REVIEWER = ThreadId.make("factory-thread:d1:2");
const LABEL = "Code review 1: approved · 1111111";

const noop = () => {};
type Variant = "slim" | "folder" | "folder-multiline";

function settledRow(
  variant: Variant,
  threadId: ThreadId,
  onActivate: (ref: ScopedThreadRef) => void,
) {
  return (
    <ul>
      <SortableThreadRow
        sortableId={threadId}
        contextDrag={false}
        sortableDisabled
        thread={makeThreadFixture({ id: threadId, environmentId: ENV, title: "Author the export" })}
        variant={variant}
        layout={DEFAULT_SIDEBAR_ROW_LAYOUT}
        variantAction="unsettle"
        settlementSupported
        snoozeSupported
        pinningSupported
        multiplePullRequestsSupported
        snoozedUntil={null}
        isPinned={false}
        dropVerb={null}
        dragOverPinned={false}
        sweepAction={null}
        wokeAt={null}
        isActive={false}
        isRouteThread={false}
        readOpensPullRequestsInRightPanel={() => false}
        jumpLabel={null}
        environmentLabel={null}
        environmentMachine="server"
        project={null}
        projectDisplayName={null}
        providerEntryByInstanceId={new Map()}
        timestampFormat="locale"
        onThreadClick={noop}
        onThreadActivate={onActivate}
        onStartRename={noop}
        onRenameTitleChange={noop}
        onCommitRename={noop}
        onCancelRename={noop}
        isRenaming={false}
        renamingTitle=""
        onContextMenu={noop}
        onSettle={noop}
        onActionSweepStart={noop}
        onUnsettle={noop}
        onSnooze={noop}
        onUnsnooze={noop}
        onUnpin={noop}
        onAcknowledgeWoke={noop}
      />
    </ul>
  );
}

function render(element: ReactElement) {
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(element);
  });
  return renderer!.root;
}

const disclosuresIn = (root: ReactTestInstance) =>
  root.findAll(
    (node) =>
      node.type === "button" &&
      typeof node.props["aria-label"] === "string" &&
      node.props["aria-label"].includes("under this delivery"),
  );

const groupedRowsIn = (root: ReactTestInstance) =>
  root.findAll((node) => node.type === "button" && node.props["data-tooltip"] === LABEL);

describe("a delivery's author row in every sidebar row variant", () => {
  state.group = {
    kind: "delivery",
    environmentId: ENV,
    authorThreadId: AUTHOR,
    threads: [
      {
        threadId: REVIEWER,
        label: {
          kind: "review",
          reviewer: null,
          number: 1,
          commit: "1111111",
          ending: "approved",
          blockingFindings: null,
        },
        waitsOnOwner: false,
      },
    ],
  };

  // The list leaves a grouped thread out of its top level wherever its author is listed, so each
  // variant an author row can take must show the disclosure that opens it. The card row draws it
  // in its title item; its base-ui parts need a DOM, so the browser tests cover that one.
  it.each<Variant>(["slim", "folder", "folder-multiline"])(
    "a settled %s row shows the count, and its threads open and close from it",
    (variant) => {
      state.chosen = false;
      const opened: Array<ScopedThreadRef> = [];
      const root = render(settledRow(variant, AUTHOR, (ref) => opened.push(ref)));
      const [disclosure, ...others] = disclosuresIn(root);
      expect(others).toHaveLength(0);
      expect(disclosure?.props["aria-label"]).toBe("Show 1 thread under this delivery");
      expect(disclosure?.props["aria-expanded"]).toBe(false);
      expect(groupedRowsIn(root)).toHaveLength(0);

      act(() => disclosure!.props.onClick({ stopPropagation: noop }));
      const [row] = groupedRowsIn(root);
      expect(disclosuresIn(root)[0]?.props["aria-expanded"]).toBe(true);
      act(() => row!.props.onClick({ stopPropagation: noop }));
      expect(opened).toEqual([{ environmentId: ENV, threadId: REVIEWER }]);

      act(() => disclosuresIn(root)[0]!.props.onClick({ stopPropagation: noop }));
      expect(groupedRowsIn(root)).toHaveLength(0);
    },
  );

  it("shows no disclosure on a row with no threads under it", () => {
    const root = render(settledRow("slim", ThreadId.make("thread-own"), noop));
    expect(disclosuresIn(root)).toHaveLength(0);
  });
});
