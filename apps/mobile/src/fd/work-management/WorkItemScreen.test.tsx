/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { WorkThreadDeliveryOf } from "@t3tools/client-runtime/fd/work-management";
import {
  type WorkComment,
  type WorkItemDetail,
  WorkItemId,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  navigate: vi.fn(),
  alert: vi.fn(),
  item: null as unknown,
  /** The Work features env-a advertises; a write needs its feature. */
  features: new Set<string>(),
  older: null as unknown,
  setOlder: vi.fn(),
  commands: {} as Record<string, ReturnType<typeof vi.fn>>,
  readDetail: vi.fn(),
  shells: [] as unknown[],
}));
const { Button } = vi.hoisted(() => ({
  Button: ({
    children,
    accessibilityLabel,
    label,
    description,
    tone,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    label?: string;
    description?: string;
    tone?: string;
    onPress?: () => void;
  }) => (
    <button
      aria-label={accessibilityLabel ?? label}
      data-description={description}
      data-tone={tone}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("react-native", () => ({
  Alert: { alert: world.alert },
  View: ({
    children,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
  }) => <div aria-label={accessibilityLabel}>{children}</div>,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: Button,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => new Map(),
  useAtom: () => [world.older, world.setOlder],
}));
vi.mock("@react-navigation/native", () => ({
  StackActions: { push: vi.fn() },
  useNavigation: () => ({ navigate: world.navigate, goBack: vi.fn(), dispatch: vi.fn() }),
  useFocusEffect: () => undefined,
}));
vi.mock("../../components/StatusPill", () => ({ StatusPill: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({ Button }));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../components/ui/ErrorBanner", () => ({
  ErrorBanner: ({ message }: { message: string }) => <p role="alert">{message}</p>,
}));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: Button }));
vi.mock("../../components/ui/ListRow", () => ({ ListRow: Button }));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({ label, description }: { label: string; description?: string }) => (
    <div role="row" aria-label={label} data-description={description} />
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ title, children }: { title?: string; children?: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    title,
    actions,
    onPressAction,
  }: {
    title: string;
    actions: ReadonlyArray<{ id: string; title: string }>;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => (
    <div role="menu" aria-label={title}>
      {actions.map((action) => (
        <button
          key={action.id}
          role="menuitem"
          aria-label={action.title}
          onClick={() => onPressAction({ nativeEvent: { event: action.id } })}
        />
      ))}
    </div>
  ),
}));
vi.mock("../../components/ui/Notice", () => ({ Notice: () => null }));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../components/ui/RowPressable", () => ({ RowPressable: Button }));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../features/files/FileMarkdownPreview", () => ({
  useMarkdownPreviewStyles: () => ({ nativeTextStyle: {} }),
}));
vi.mock("../../features/layout/useOpenWorkspaceDetail", () => ({
  useOpenWorkspaceDetail: () => vi.fn(),
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("../../lib/scopedEntities", () => ({ scopedThreadKey: () => "key" }));
vi.mock("@t3tools/client-runtime/relative-time", () => ({
  formatRelativeTimeLabel: () => "1m ago",
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "uuid" }));
vi.mock("../../native/SelectableMarkdownText", () => ({
  SelectableMarkdownText: ({ markdown }: { markdown: string }) => <p>{markdown}</p>,
}));
vi.mock("../../state/entities", () => ({ useThreadShells: () => world.shells }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) => (world.commands[command] ??= vi.fn()),
}));
vi.mock("../../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => world.readDetail,
}));
vi.mock("../../state/use-composer-drafts", () => ({}));
// Status marks draw through react-native-svg, which these tests do not load.
vi.mock("./WorkStatusMark", () => ({
  WorkStatusMark: () => null,
  useWorkStatusWorkflows: () => new Map(),
}));
vi.mock("./shared", () => ({
  MenuRow: ({
    label,
    actions,
    onSelect,
  }: {
    label: string;
    actions: ReadonlyArray<{ id: string; title: string }>;
    onSelect: (id: string) => void;
  }) => (
    <div role="row" aria-label={label}>
      {actions.map((action) => (
        <button
          key={action.id}
          data-row-action={action.title}
          onClick={() => onSelect(action.id)}
        />
      ))}
    </div>
  ),
  Rows: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Field: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  WorkSheet: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  STATUS_LABELS: { todo: "To do", done: "Done" },
}));
vi.mock("./state", () => ({
  useWorkItem: () => ({
    ref: (world.item as WorkItemDetail).ref,
    query: { error: null, isPending: false, refresh: vi.fn() },
    item: world.item,
  }),
  useWorkShellsKnown: () => true,
  useWorkWritable: (_: unknown, __: unknown, feature: string) => world.features.has(feature),
  workCommands: {
    refresh: "refresh",
    setStatus: "setStatus",
    updateItem: "updateItem",
    setLink: "setLink",
    dismissResult: "dismissResult",
    restoreResult: "restoreResult",
    comment: "comment",
    commentsPage: "commentsPage",
    editComment: "editComment",
    deleteComment: "deleteComment",
    logTime: "logTime",
    deleteTimeLog: "deleteTimeLog",
    startThread: "startThread",
  },
  workEnvironment: { breakdownProposals: () => "breakdown-proposals", detail: "detail" },
  workOlderCommentsAtom: () => "older-comments",
  workOlderCommentsKey: () => "key",
}));
vi.mock("./useOpenWorkThread", () => ({ useOpenWorkThread: () => vi.fn() }));
vi.mock("./WorkParentRow", () => ({ WorkParentRow: () => null }));

import { WorkItemScreen } from "./WorkItemScreen";

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("10001"),
};

const comment = (overrides: Partial<WorkComment> = {}): WorkComment => ({
  id: "c1",
  author: { id: "ann", label: "Ann" },
  body: "Can we ship this today?\nIt blocks the release.",
  createdAt: "2026-12-10T10:00:00.000Z",
  updatedAt: null,
  ...overrides,
});

const jira = (overrides: Partial<WorkItemDetail> = {}) =>
  ({
    ref,
    kind: "jira",
    key: "PROJ-1",
    title: "Ship",
    status: "todo",
    nativeStatus: null,
    blocked: false,
    priority: null,
    labels: [],
    assignee: null,
    parent: null,
    blockedBy: [],
    url: "https://jira.example/browse/PROJ-1",
    updatedAt: null,
    revision: "r1",
    invalid: null,
    body: "",
    bodyTruncated: false,
    bodyFidelity: "exact",
    comments: [],
    commentsTruncated: false,
    children: [],
    blocking: [],
    links: [],
    transitions: [],
    fixVersions: ["1.2"],
    time: {
      originalEstimate: "1d",
      originalEstimateSeconds: 28_800,
      timeSpent: "2h",
      timeSpentSeconds: 7_200,
      remaining: "6h",
      remainingSeconds: 21_600,
      logs: [],
      logsTruncated: false,
    },
    capabilities: {
      create: true,
      statuses: ["todo", "in_progress", "done"],
      fields: ["title", "body", "labels", "fixVersions"],
      comments: "add",
      commentEdits: true,
      transitions: false,
      people: true,
    },
    ...overrides,
  }) as WorkItemDetail;

const github = () =>
  jira({
    kind: "github",
    key: "#12",
    time: undefined,
    fixVersions: undefined,
    capabilities: {
      create: true,
      statuses: ["todo", "done"],
      fields: ["title", "body", "labels"],
      comments: "add",
      commentEdits: true,
      transitions: false,
      people: true,
    },
  } as Partial<WorkItemDetail>);

let root: Root;
let container: HTMLElement;

const render = (item: WorkItemDetail) => {
  world.item = item;
  act(() =>
    root.render(
      <WorkItemScreen
        {...({
          route: {
            params: { environmentId, projectId, sourceId: ref.sourceId, itemId: ref.itemId },
          },
        } as Parameters<typeof WorkItemScreen>[0])}
      />,
    ),
  );
};
const details = () => container.querySelector("section[aria-label='Details']")!;
const byLabel = (scope: Element, label: string) =>
  scope.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const menuItems = () =>
  [...container.querySelectorAll("button[role='menuitem']")].map((item) =>
    item.getAttribute("aria-label"),
  );
const press = (label: string) =>
  act(async () => {
    byLabel(container, label)!.click();
  });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  world.features = new Set(["items.write", "comments", "items.time"]);
  world.older = null;
  world.shells = [];
  world.commands = {};
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the item's lead action", () => {
  const tone = (label: string) => byLabel(container, label)?.getAttribute("data-tone");
  beforeEach(() => world.features.add("threads.start"));

  it("leads with Start on a todo item with no thread", () => {
    render(jira());
    expect(tone("Start")).toBe("primary");
  });

  it("still offers Start on a done or cancelled item, but not as the lead", () => {
    for (const status of ["done", "cancelled"] as const) {
      render(jira({ status }));
      expect(byLabel(container, "Start")).not.toBeNull();
      expect(tone("Start")).toBe("secondary");
    }
  });

  it("leads with Mark done where the waiting card offers it, never with Start", () => {
    render(
      jira({
        status: "in_progress",
        held: { ended: "thread", outcome: "finished", at: "2026-12-10T10:00:00.000Z" },
      } as Partial<WorkItemDetail>),
    );
    expect(tone("Mark PROJ-1 done")).toBe("primary");
    expect(tone("Start")).toBe("secondary");
  });

  const idleShell = {
    id: "thread-a",
    environmentId,
    settledAt: null,
    archivedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    latestRun: null,
  };
  const linked = (run: { status: string } | null) =>
    jira({
      status: "in_progress",
      links: [
        {
          ref,
          threadId: "thread-a",
          source: "agent",
          linkedAt: "2026-10-31T00:00:00.000Z",
          snapshot: { key: "PROJ-1", title: "T", status: "in_progress", url: null, revision: "r1" },
          run,
        },
      ],
    } as unknown as Partial<WorkItemDetail>);

  it("leads with Continue thread while a linked thread is open", () => {
    world.shells = [idleShell];
    render(linked(null));
    expect(tone("Continue thread")).toBe("primary");
    expect(tone("Start")).toBe("secondary");
  });

  it("leads with Mark done over Continue thread once the linked thread's run completed", () => {
    world.shells = [idleShell];
    render(linked({ status: "completed" }));
    expect(tone("Mark PROJ-1 done")).toBe("primary");
    expect(tone("Continue thread")).toBe("secondary");
    expect(tone("Start")).toBe("secondary");
  });
});

describe("the item's Time row", () => {
  it("shows a Jira item's three totals and opens the Time sheet", async () => {
    render(jira());
    const row = byLabel(details(), "Time");

    expect(row?.tagName).toBe("BUTTON");
    expect(row?.dataset.description).toBe("2h logged of 8h, 6h left");
    await press("Time");
    expect(world.navigate).toHaveBeenCalledWith(
      "WorkEdit",
      expect.objectContaining({ field: "time", itemId: ref.itemId }),
    );
  });

  it("is absent from a GitHub item", () => {
    render(github());

    expect(byLabel(details(), "Time")).toBeNull();
  });

  it("only shows the totals where the server does not log time", () => {
    world.features.delete("items.time");
    render(jira());
    const row = byLabel(details(), "Time");

    expect(row?.getAttribute("role")).toBe("row");
    expect(row?.dataset.description).toBe("2h logged of 8h, 6h left");
  });
});

describe("the item's relationship rows", () => {
  const blockersOf = () =>
    [...details().querySelectorAll<HTMLElement>("[aria-label='Blocked by']")].map(
      (row) => row.dataset.description,
    );

  it("shows each blocker with its status, and no empty Blocked by row", () => {
    const blockers = [WorkItemId.make("PROJ-2"), WorkItemId.make("PROJ-3")];
    render(
      jira({
        blockedBy: blockers,
        related: blockers.map((itemId) => ({ itemId, key: itemId, status: "done" as const })),
      }),
    );
    expect(blockersOf()).toEqual(["PROJ-2 · Done", "PROJ-3 · Done"]);

    render(jira({ capabilities: { ...jira().capabilities, fields: ["blockedBy", "parent"] } }));
    expect(blockersOf()).toEqual([]);
    expect(byLabel(details(), "Add parent or blocker")).not.toBeNull();
  });
});

describe("the item's Fix versions row", () => {
  it("opens the versions sheet where the source has versions", async () => {
    render(jira());

    expect(byLabel(details(), "Fix versions")?.dataset.description).toBe("1.2");
    await press("Fix versions");
    expect(world.navigate).toHaveBeenCalledWith(
      "WorkEdit",
      expect.objectContaining({ field: "fixVersions" }),
    );
  });

  it("is read-only without Work write access and absent from a source without versions", () => {
    world.features.delete("items.write");
    render(jira());
    expect(byLabel(details(), "Fix versions")?.getAttribute("role")).toBe("row");

    act(() => root.unmount());
    root = createRoot(container);
    render(github());
    expect(byLabel(details(), "Fix versions")).toBeNull();
  });
});

describe("a comment's menu", () => {
  it("replies by opening the comment sheet on the comment, its quote kept out of the text", async () => {
    render(jira({ comments: [comment()] }));

    expect(menuItems()).toEqual(["Reply"]);
    await press("Reply");
    expect(world.navigate).toHaveBeenCalledWith("WorkComment", {
      environmentId,
      projectId,
      sourceId: ref.sourceId,
      itemId: ref.itemId,
      reply: {
        quote: "> Ann wrote:\n> Can we ship this today?\n> It blocks the release.\n\n",
        author: "Ann",
        preview: "Can we ship this today?",
      },
    });
  });

  it("edits and deletes one's own comment, after a confirmation", async () => {
    const mine = comment({ mine: true, mentions: [{ id: "bo", label: "Bo" }] });
    world.commands.deleteComment = vi.fn().mockResolvedValue({ _tag: "Success", value: undefined });
    render(jira({ comments: [mine] }));

    expect(menuItems()).toEqual(["Reply", "Edit", "Delete comment"]);
    await press("Edit");
    expect(world.navigate).toHaveBeenCalledWith(
      "WorkComment",
      expect.objectContaining({
        edit: { commentId: "c1", body: mine.body, mentions: [{ id: "bo", label: "Bo" }] },
      }),
    );

    await press("Delete comment");
    expect(world.commands.deleteComment).not.toHaveBeenCalled();
    const [, , buttons] = world.alert.mock.calls[0] as [
      string,
      string,
      Array<{ text: string; onPress?: () => Promise<void> }>,
    ];
    await act(async () => buttons.find((button) => button.text === "Delete comment")!.onPress!());
    expect(world.commands.deleteComment).toHaveBeenCalledWith({
      environmentId,
      input: { ref, commentId: "c1" },
    });
  });

  it("asks before unlinking a thread, with Cancel beside Unlink", async () => {
    world.features.add("links");
    render(
      jira({
        links: [
          {
            ref,
            threadId: "thread-a",
            source: "agent",
            linkedAt: "2026-10-31T00:00:00.000Z",
            snapshot: { key: "PROJ-1", title: "T", status: "todo", url: null, revision: "r1" },
            run: null,
          },
        ],
      } as unknown as Partial<WorkItemDetail>),
    );
    await press("Unlink");
    expect(world.alert).toHaveBeenCalledTimes(1);
    const [, , buttons] = world.alert.mock.calls[0] as [string, string, Array<{ text: string }>];
    expect(buttons.map((button) => button.text)).toEqual(["Cancel", "Unlink"]);
  });

  it("labels a delivery's thread by the name its delivery gives it, not the thread's title", () => {
    const threadLink = {
      ref,
      threadId: "thread-review",
      source: "started",
      linkedAt: "2026-10-31T00:00:00.000Z",
      snapshot: { key: "PROJ-1", title: "T", status: "todo", url: null, revision: "r1" },
      run: null,
    };
    const deliveries = Object.assign(() => null, {
      ThreadDeliveries: ({
        children,
      }: {
        readonly children: (deliveryOf: WorkThreadDeliveryOf | null) => ReactNode;
      }) =>
        children(() => ({ deliveryId: "d1", role: "Reviewer", name: "Review 2", latest: true })),
    });
    world.item = jira({ links: [threadLink] } as unknown as Partial<WorkItemDetail>);
    act(() =>
      root.render(
        <WorkItemScreen
          {...({
            route: {
              params: { environmentId, projectId, sourceId: ref.sourceId, itemId: ref.itemId },
            },
          } as Parameters<typeof WorkItemScreen>[0])}
          itemSection={deliveries}
        />,
      ),
    );
    const threads = container.querySelector("section[aria-label='Threads']")!;
    expect(byLabel(threads, "Review 2")?.getAttribute("role")).toBe("row");
  });

  it("offers no Edit or Delete for a comment Work posted, nor any entry without write access", () => {
    render(jira({ comments: [comment({ mine: true, postedByWork: true })] }));
    expect(menuItems()).toEqual(["Reply"]);

    world.features.clear();
    act(() => root.unmount());
    root = createRoot(container);
    render(jira({ comments: [comment({ mine: true })] }));
    expect(menuItems()).toEqual([]);
  });

  it("offers no Edit or Delete where the source keeps comments add-only", () => {
    render(
      jira({
        comments: [comment({ mine: true })],
        capabilities: { ...jira().capabilities, commentEdits: false },
      }),
    );
    expect(menuItems()).toEqual(["Reply"]);
  });
});

describe("Factory comments", () => {
  const deliveryId = "0f1e2d3c-4b5a-4968-8776-655443322110";
  const factory = (id: string, text: string, update: number) =>
    comment({
      id,
      author: { id: "factory", label: "Factory" },
      body: `${text} Factory delivery ${deliveryId}, update ${update}.`,
    });
  const shownComments = () =>
    [...container.querySelectorAll("section[aria-label='Comments'] p")].map(
      (node) => node.textContent,
    );

  it("fold one delivery's run into one line, never a person's comment, and open to the run", async () => {
    render(
      jira({
        comments: [
          factory("f1", "Started.", 1),
          factory("f2", "Plan approved.", 2),
          factory("f3", "Pull request opened.", 3),
          comment({ id: "c9", body: "Looks good to me." }),
        ],
      }),
    );

    const fold = byLabel(container, "Pull request opened. · 1m ago");
    expect(fold?.tagName).toBe("BUTTON");
    expect(shownComments()).toEqual(["Looks good to me."]);

    await press("Pull request opened. · 1m ago");
    expect(shownComments()).toEqual([
      "Started.",
      "Plan approved.",
      "Pull request opened.",
      "Looks good to me.",
    ]);
  });

  it("stay open, and stay closed, when another update joins the run", async () => {
    const run = [factory("f1", "Started.", 1), factory("f2", "Plan approved.", 2)];
    render(jira({ comments: run }));
    await press("Plan approved. · 1m ago");

    render(jira({ comments: [...run, factory("f3", "Pull request opened.", 3)] }));
    expect(byLabel(container, "Pull request opened. · 1m ago")?.tagName).toBe("BUTTON");
    expect(shownComments()).toEqual(["Started.", "Plan approved.", "Pull request opened."]);

    await press("Pull request opened. · 1m ago");
    render(
      jira({
        comments: [...run, factory("f3", "Pull request opened.", 3), factory("f4", "Merged.", 4)],
      }),
    );
    expect(byLabel(container, "Merged. · 1m ago")?.tagName).toBe("BUTTON");
    expect(shownComments()).toEqual([]);
  });
});

describe("comment threads", () => {
  const bob = { id: "bob", label: "Bob" };
  const textsIn = (scope: Element | null) =>
    [...(scope?.querySelectorAll("p") ?? [])].map((node) => node.textContent);

  it("set a reply in under the comment it quotes, without the quote, and a reply to it after it", () => {
    render(
      jira({
        comments: [
          comment({ id: "c1", body: "Login fails." }),
          comment({ id: "c2", body: "Apart.", author: bob }),
          comment({
            id: "c3",
            body: "> Ann wrote:\n> Login fails.\n\nWhich browser?",
            author: bob,
          }),
          comment({ id: "c4", body: "> Bob wrote:\n> Which browser?\n\nSafari." }),
        ],
      }),
    );
    const thread = byLabel(container, "Replies to Ann");
    expect(textsIn(thread)).toEqual([
      "Which browser?",
      "> Bob wrote:\n> Which browser?\n\nSafari.",
    ]);
    expect(textsIn(container.querySelector("section[aria-label='Comments']"))).toEqual([
      "Login fails.",
      "Which browser?",
      "> Bob wrote:\n> Which browser?\n\nSafari.",
      "Apart.",
    ]);
  });

  it("leave a reply whose comment is not loaded at the top level with its quote", () => {
    const body = "> Ann wrote:\n> Login fails.\n\nWhich browser?";
    render(jira({ comments: [comment({ id: "c3", body, author: bob })] }));
    expect(byLabel(container, "Replies to Ann")).toBeNull();
    expect(textsIn(container.querySelector("section[aria-label='Comments']"))).toEqual([body]);
  });
});

describe("older comments", () => {
  it("load from the top of the list, kept with the ones shown", async () => {
    const latest = comment({ id: "c2", body: "Latest" });
    const earlier = comment({ id: "c0", body: "Earlier" });
    world.commands.commentsPage = vi
      .fn()
      .mockResolvedValue({ _tag: "Success", value: { comments: [earlier] } });
    render(jira({ comments: [latest], commentsTruncated: true, commentsCursor: "page-2" }));

    await press("Show older comments");
    expect(world.commands.commentsPage).toHaveBeenCalledWith({
      environmentId,
      input: { ref, cursor: "page-2" },
    });
    expect(world.setOlder).toHaveBeenCalledWith({
      comments: [earlier, latest],
      cursor: undefined,
    });
  });

  it("show what was loaded above the item's own, with no more to load", () => {
    world.older = { comments: [comment({ id: "c0", body: "Earlier" })], cursor: undefined };
    render(jira({ comments: [comment({ id: "c2", body: "Latest" })], commentsTruncated: true }));
    const shown = [...container.querySelectorAll("section[aria-label='Comments'] p")].map(
      (node) => node.textContent,
    );

    expect(shown).toEqual(["Earlier", "Latest"]);
    expect(byLabel(container, "Show older comments")).toBeNull();
  });
});

describe("Undo of a status change on a Jira item", () => {
  const toTodo = (id: string, toName: string) => ({
    id,
    name: toName,
    to: "todo" as const,
    toName,
    requiresFields: false,
  });
  const backlog = () =>
    jira({
      nativeStatus: { id: "2", name: "Backlog" },
      transitions: [{ ...toTodo("31", "Refinement"), to: "in_progress" }],
      capabilities: { ...jira().capabilities, transitions: true, statuses: [] },
    });
  const movedToRefinement = async () => {
    world.commands.setStatus = vi.fn().mockResolvedValue({
      _tag: "Success",
      value: {
        ...backlog(),
        status: "in_progress",
        nativeStatus: { id: "3", name: "Refinement" },
        revision: "r2",
      },
    });
    render(backlog());
    await act(async () =>
      container.querySelector<HTMLElement>("[data-row-action='Refinement']")!.click(),
    );
    world.commands.setStatus.mockClear();
  };
  const transitionsBack = (transitions: ReadonlyArray<ReturnType<typeof toTodo>>) =>
    world.readDetail.mockResolvedValue({ _tag: "Success", value: { ...backlog(), transitions } });

  it("goes straight back through the transition to the status it left", async () => {
    await movedToRefinement();
    transitionsBack([
      toTodo("41", "On Hold"),
      toTodo("42", "Backlog"),
      toTodo("43", "Ready for QA"),
    ]);
    await press("Undo");
    expect(world.alert).not.toHaveBeenCalled();
    expect(world.commands.setStatus).toHaveBeenCalledTimes(1);
    expect(world.commands.setStatus).toHaveBeenCalledWith({
      environmentId,
      input: { ref, transitionId: "42", expectedRevision: "r2", restoreRelease: "uuid" },
    });
  });

  it("names the status in the chooser when several transitions reach it", async () => {
    await movedToRefinement();
    transitionsBack([toTodo("41", "On Hold"), toTodo("42", "Backlog"), toTodo("44", "Backlog")]);
    await press("Undo");
    expect(world.commands.setStatus).not.toHaveBeenCalled();
    const [title, message, buttons] = world.alert.mock.calls[0] as [
      string,
      string,
      Array<{ text: string }>,
    ];
    expect(title).toBe("Choose a transition");
    expect(message).toBe("Several transitions reach Backlog:");
    expect(buttons.map((button) => button.text)).toEqual(["Backlog", "Backlog", "Cancel"]);
  });
});
