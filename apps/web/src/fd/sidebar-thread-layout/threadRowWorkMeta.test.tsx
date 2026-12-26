import type { FactoryThreadGroup } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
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

// Rows read their age against this minute, not the wall clock.
const FIXED_MINUTE = "2026-12-14T12:00";
vi.mock("../../hooks/useNowMinute", () => ({ useNowMinute: () => FIXED_MINUTE }));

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

function cardRow(
  threadId: ThreadId,
  overrides: Partial<Parameters<typeof makeThreadFixture>[0]> = {},
  variant: "card" | "folder" = "card",
) {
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
            ...overrides,
          })}
          variant={variant}
          layout={DEFAULT_SIDEBAR_ROW_LAYOUT}
          variantAction="unsettle"
          settlementSupported
          snoozeSupported={false}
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

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

describe("a sidebar card row of a finished thread the owner has not opened since", () => {
  const NOW = Date.parse(`${FIXED_MINUTE}:00.000Z`);
  const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

  // No live session, so the row is quiet rather than waiting on the agent.
  const unread = {
    runtime: null,
    lastVisitedAt: hoursAgo(5),
    latestRun: {
      runId: "run-1" as never,
      status: "completed" as const,
      assistantMessageId: null,
      requestedAt: hoursAgo(3.5),
      startedAt: hoursAgo(3.5),
      completedAt: hoursAgo(3.5),
    },
  };

  const unseenDots = (root: ReactTestInstance) =>
    root.findAll(
      (node) =>
        typeof node.type === "string" && node.props["aria-label"] === "Finished, not seen yet",
    );
  // Classes on the dot or its ancestors that would keep its tooltip shut or hide it on hover.
  const hoverBlockers = (dot: ReactTestInstance) => {
    const found: string[] = [];
    for (let at: ReactTestInstance | null = dot; at !== null; at = at.parent) {
      if (at.props["data-sidebar-row"] !== undefined) break;
      if (typeof at.type !== "string") continue;
      for (const token of String(at.props.className ?? "").split(/\s+/)) {
        if (/(^|:)pointer-events-none$|(^|:)opacity-0$|(^|:)invisible$/.test(token)) {
          found.push(token);
        }
      }
    }
    return found;
  };

  it.each(["card", "folder"] as const)(
    "keeps the %s row's dot hoverable and visible while the row controls show",
    (variant) => {
      state.linkedThreadId = null;
      const root = cardRow(ThreadId.make(`thread-unread-${variant}`), unread, variant);
      const dots = unseenDots(root);
      expect(dots).toHaveLength(1);
      expect(hoverBlockers(dots[0]!)).toEqual([]);
      expect(textOf(root)).toContain("3h");
    },
  );

  it("keeps its age, with the unread dot beside it instead of the word Done", () => {
    state.linkedThreadId = null;
    const root = cardRow(ThreadId.make("thread-unread"), unread);
    const text = textOf(root);
    expect(text).toContain("3h");
    expect(text).not.toContain("Done");
    const dots = root.findAll(
      (node) =>
        typeof node.type === "string" && node.props["aria-label"] === "Finished, not seen yet",
    );
    expect(dots).toHaveLength(1);
    expect(dots[0]!.props["data-tooltip"]).toBe("Finished, not seen yet");
  });

  it("has no dot once it has been opened", () => {
    state.linkedThreadId = null;
    const root = cardRow(ThreadId.make("thread-seen"), { ...unread, lastVisitedAt: hoursAgo(1) });
    expect(textOf(root)).toContain("3h");
    expect(
      root.findAll((node) => node.props["aria-label"] === "Finished, not seen yet"),
    ).toHaveLength(0);
  });
});
