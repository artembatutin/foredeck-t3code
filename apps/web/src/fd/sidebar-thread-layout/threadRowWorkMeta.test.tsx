import type { FactoryThreadGroup } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, type ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";
import { describe, expect, it, vi } from "vite-plus/test";

const ENV = EnvironmentId.make("environment-local");
const AUTHOR = ThreadId.make("factory-thread:d1:1");
const REVIEWER = ThreadId.make("factory-thread:d1:2");
const FIXER = ThreadId.make("factory-thread:d1:3");
const KEY = "fd-he4qwg";

const state = vi.hoisted(() => ({
  group: null as FactoryThreadGroup | null,
  linkedThreadId: null as string | null,
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mFallback,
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
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { readonly children: ReactNode }) => children,
  TooltipTrigger: ({
    render,
    children,
  }: {
    readonly render: ReactElement;
    readonly children: ReactNode;
  }) => cloneElement(render, {}, children),
  TooltipPopup: () => null,
}));

// One delivery, open, and one thread linked to a Work item; every other thread has neither.
vi.mock("../factory/threadGroups", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useFactoryThreadGroup: (ref: ScopedThreadRef) =>
    state.group !== null && state.group.authorThreadId === ref.threadId ? state.group : null,
  useFactoryThreadGroupOpen: () => ({
    open: true,
    held: false,
    routeThreadId: null,
    toggle: () => {},
  }),
}));
vi.mock("../work-management/state", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useWorkReadable: () => true,
  useThreadWorkLinks: (_environmentId: EnvironmentId, threadId: ThreadId) =>
    threadId === state.linkedThreadId ? [{ snapshot: { key: KEY, title: "A delete dialog" } }] : [],
}));

const { SortableThreadRow } = await import("../../components/sidebar/SidebarThreadRow");
const { DEFAULT_SIDEBAR_ROW_LAYOUT } = await import("../../components/sidebar/sidebarRowLayout");
const { makeThreadFixture } = await import("../../test-fixtures");

const noop = () => {};

function cardRow(threadId: ThreadId) {
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <ul>
        <SortableThreadRow
          sortableId={threadId}
          contextDrag={false}
          sortableDisabled
          thread={makeThreadFixture({
            id: threadId,
            environmentId: ENV,
            title: "A delete dialog quotes the item it removes",
          })}
          variant="card"
          layout={DEFAULT_SIDEBAR_ROW_LAYOUT}
          variantAction="unsettle"
          settlementSupported
          snoozeSupported={false}
          pinningSupported
          isPinned={false}
          dropVerb={null}
          dragOverPinned={false}
          sweepAction={null}
          snoozeWakeLabelText={null}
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
          onThreadActivate={noop}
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
      </ul>,
    );
  });
  return renderer!.root;
}

const lineOf = (node: ReactTestInstance): unknown => {
  for (let at: ReactTestInstance | null = node; at !== null; at = at.parent) {
    if (typeof at.type === "string" && at.props["data-row-line"] !== undefined) {
      return at.props["data-row-line"];
    }
  }
  return null;
};

const workChip = (root: ReactTestInstance) =>
  root.find((node) => node.type === "span" && node.props["aria-label"] === `Linked work: ${KEY}`);
const disclosure = (root: ReactTestInstance) =>
  root.find(
    (node) =>
      node.type === "button" &&
      typeof node.props["aria-label"] === "string" &&
      node.props["aria-label"].includes("under this delivery"),
  );
const metaLines = (root: ReactTestInstance) =>
  root.findAll((node) => node.type === "div" && node.props["data-row-line"] === "meta");

describe("a sidebar card row's Work chip and delivery disclosure", () => {
  state.group = {
    environmentId: ENV,
    authorThreadId: AUTHOR,
    threads: [
      {
        threadId: REVIEWER,
        label: {
          kind: "review",
          reviewer: null,
          number: 1,
          commit: "1602e1a",
          ending: "approved",
          blockingFindings: null,
        },
        waitsOnOwner: false,
      },
      {
        threadId: FIXER,
        label: { kind: "attempt", stage: "repair", attempt: 1, running: false },
        waitsOnOwner: false,
      },
    ],
  };

  it("sit on the meta line of a linked delivery thread, leaving the title its line", () => {
    state.linkedThreadId = AUTHOR;
    const root = cardRow(AUTHOR);
    expect(lineOf(workChip(root))).toBe("meta");
    expect(lineOf(disclosure(root))).toBe("meta");
  });

  it("give each thread under the delivery a role mark at the titles' left edge", () => {
    state.linkedThreadId = AUTHOR;
    const root = cardRow(AUTHOR);
    const children = root.findAll(
      (node) => node.type === "button" && typeof node.props["data-tooltip"] === "string",
    );
    expect(children.map((child) => child.props["data-tooltip"])).toEqual([
      "Code review 1: approved · 1602e1a",
      "Repair, attempt 1",
    ]);
    for (const child of children) {
      expect(child.props.className).toContain("pl-(--sidebar-row-content-inset)");
    }
    expect(
      children.map(
        (child) =>
          child.find((node) => node.props["data-role-mark"] !== undefined).props["data-role-mark"],
      ),
    ).toEqual(["review", "attempt"]);
  });

  it("leave a thread with no Work link and no delivery as it was, its empty meta line folded", () => {
    state.linkedThreadId = null;
    const root = cardRow(ThreadId.make("thread-own"));
    expect(
      root.findAll(
        (node) => node.type === "span" && node.props["aria-label"]?.startsWith?.("Linked"),
      ),
    ).toHaveLength(0);
    expect(metaLines(root)).toHaveLength(0);
  });
});
