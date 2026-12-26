import { isValidElement, type ReactNode, useSyncExternalStore } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";

type SourcesView = { data: { sources: Array<object> } | null; error: string | null };

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  setLink: vi.fn(),
  links: [] as Array<object>,
  // False until the thread's links publish, as a links query that has not been read yet.
  linksRead: true,
  // Each environment's sources as the server lists them for a request.
  sources: vi.fn(),
  requested: [] as Array<{ environmentId: string; input: { includeDisconnected: boolean } }>,
  // Each linked item as it reads now, by request.
  detail: vi.fn(),
  // Moves when a query publishes, as a mounted query's atom re-renders its reader.
  published: 0,
  readers: new Set<() => void>(),
  // What the delivery says of an item while it applies; null when it says nothing.
  signalWord: null as string | null,
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mSource,
    T: passthrough,
    Var: passthrough,
  };
});
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("../../components/chat/ThreadDetailsControl", () => ({
  ThreadDetailsControl: (props: object) => <button {...props} />,
}));
vi.mock("../../components/chat/ThreadDetailsSection", () => ({
  ThreadDetailsSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../../state/entities", () => ({
  // The thread lives in the assistant's scratch project, which owns no source.
  useThreadShell: () => ({ projectId: "scratch-project" }),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: { read: () => SourcesView } | null) => {
    useSyncExternalStore(
      (reader) => {
        mocks.readers.add(reader);
        return () => mocks.readers.delete(reader);
      },
      () => mocks.published,
    );
    return atom?.read() ?? { data: null, error: null, refresh: () => undefined };
  },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.setLink }));
vi.mock("./LinkWorkItemDialog", () => ({ openLinkWorkItemDialog: () => undefined }));
vi.mock("./shared", async (importOriginal) => ({
  STATUS_LABELS: { todo: "To do", done: "Done" },
  workCommandError: (await importOriginal<typeof import("./shared")>()).workCommandError,
}));
vi.mock("./state", () => ({
  useWorkReadable: () => true,
  useWorkWritable: () => true,
  workCommands: { setLink: "set-link" },
  workEnvironment: {
    links: () => ({
      read: () =>
        mocks.linksRead
          ? { data: { links: mocks.links }, error: null }
          : { data: null, error: null },
    }),
    detail: (request: { environmentId: string; input: { ref: { itemId: string } } }) => ({
      read: () => mocks.detail(request),
    }),
    sources: (request: { environmentId: string; input: { includeDisconnected: boolean } }) => {
      mocks.requested.push(request);
      return { read: () => mocks.sources(request) };
    },
  },
}));

import { LinkedWorkSection } from "./LinkedWorkSection";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const threadId = ThreadId.make("assistant-thread");
const ownSource = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const otherSource = WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");
const itemOwner = ProjectId.make("item-project");

const link = (sourceId: WorkSourceId, itemId: string, status = "todo") => ({
  ref: { sourceId, itemId: WorkItemId.make(itemId) },
  threadId,
  source: "agent",
  linkedAt: "2026-10-31T00:00:00.000Z",
  snapshot: { key: itemId, title: `Title of ${itemId}`, status, url: null, revision: "r1" },
  run: null,
});
const listed = (
  ...sources: Array<{ sourceId: WorkSourceId; projectId: ProjectId }>
): SourcesView => ({
  data: { sources },
  error: null,
});

let views: Array<ReactTestRenderer> = [];
const render = async (environmentId: EnvironmentId = envA) => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<LinkedWorkSection environmentId={environmentId} threadId={threadId} />);
  });
  views.push(view);
  return view;
};
const row = (view: ReactTestRenderer, key: string) =>
  view.root
    .findAllByType("button")
    .find((node) => node.findAllByType("span").some((span) => span.children[0] === key))!;
const rowText = (view: ReactTestRenderer, key: string) =>
  row(view, key)
    .findAllByType("span")
    .flatMap((span) => span.children)
    .join(" ");
const labelOf = (children: unknown) =>
  isValidElement<{ children?: unknown }>(children) ? children.props.children : children;
const unlink = (view: ReactTestRenderer) =>
  view.root.findAllByType("button").filter((node) => labelOf(node.props.children) === "Unlink");
const publish = (view: SourcesView) =>
  act(async () => {
    mocks.sources.mockReturnValue(view);
    mocks.published += 1;
    for (const reader of mocks.readers) reader();
  });
const publishDetail = (detail: (request: { input: { ref: { itemId: string } } }) => object) =>
  act(async () => {
    mocks.detail.mockImplementation(detail);
    mocks.published += 1;
    for (const reader of mocks.readers) reader();
  });
const publishLinks = (links: Array<object>) =>
  act(async () => {
    mocks.links = links;
    mocks.linksRead = true;
    mocks.published += 1;
    for (const reader of mocks.readers) reader();
  });
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const texts = (view: ReactTestRenderer) => view.root.findAllByType("p").map(textOf);
const click = (button: ReactTestInstance) =>
  act(async () => {
    button.props.onClick();
  });

beforeEach(() => {
  mocks.links = [];
  mocks.linksRead = true;
  mocks.requested = [];
  mocks.signalWord = null;
});

afterEach(async () => {
  await act(async () => {
    for (const view of views) view.unmount();
  });
  views = [];
  vi.resetAllMocks();
});

describe("before the thread's links are read", () => {
  it("says nothing of the links, then shows them once they arrive", async () => {
    mocks.linksRead = false;
    mocks.sources.mockReturnValue(listed({ sourceId: ownSource, projectId: itemOwner }));
    const view = await render();
    expect(texts(view)).not.toContain("No linked work items.");
    expect(view.root.findAllByType("li")).toHaveLength(0);

    await publishLinks([link(ownSource, "fd-aaaaaa")]);
    expect(rowText(view, "fd-aaaaaa")).toContain("Title of fd-aaaaaa");
    expect(texts(view)).not.toContain("No linked work items.");
  });

  it("says there are none once an empty list is read", async () => {
    mocks.linksRead = false;
    const view = await render();
    await publishLinks([]);
    expect(texts(view)).toContain("No linked work items.");
  });
});

describe("opening a linked item", () => {
  it("opens the project of the item's source, not the thread's", async () => {
    mocks.links = [link(ownSource, "fd-aaaaaa")];
    mocks.sources.mockReturnValue(listed({ sourceId: ownSource, projectId: itemOwner }));
    const view = await render();

    await click(row(view, "fd-aaaaaa"));
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/work",
      search: {
        project: "env-a:item-project",
        item: `${ownSource}:fd-aaaaaa`,
      },
    });
  });

  it("opens each of a thread's items in its own project", async () => {
    const secondOwner = ProjectId.make("second-project");
    mocks.links = [link(ownSource, "fd-aaaaaa"), link(otherSource, "fd-bbbbbb")];
    mocks.sources.mockReturnValue(
      listed(
        { sourceId: ownSource, projectId: itemOwner },
        { sourceId: otherSource, projectId: secondOwner },
      ),
    );
    const view = await render();

    await click(row(view, "fd-bbbbbb"));
    expect(mocks.navigate.mock.lastCall?.[0].search.project).toBe("env-a:second-project");
    await click(row(view, "fd-aaaaaa"));
    expect(mocks.navigate.mock.lastCall?.[0].search.project).toBe("env-a:item-project");
  });

  it("stays in the thread's environment", async () => {
    mocks.links = [link(ownSource, "fd-aaaaaa")];
    mocks.sources.mockImplementation(({ environmentId }: { environmentId: string }) =>
      environmentId === envB
        ? listed({ sourceId: ownSource, projectId: itemOwner })
        : listed({ sourceId: ownSource, projectId: ProjectId.make("same-source-id-elsewhere") }),
    );
    const view = await render(envB);

    await click(row(view, "fd-aaaaaa"));
    expect(mocks.navigate.mock.lastCall?.[0].search.project).toBe("env-b:item-project");
  });

  it("still names the project of a source that has been disconnected", async () => {
    mocks.links = [link(ownSource, "fd-aaaaaa")];
    mocks.sources.mockImplementation(({ input }: { input: { includeDisconnected: boolean } }) =>
      input.includeDisconnected ? listed({ sourceId: ownSource, projectId: itemOwner }) : listed(),
    );
    const view = await render();

    await click(row(view, "fd-aaaaaa"));
    expect(mocks.navigate.mock.lastCall?.[0].search.project).toBe("env-a:item-project");
  });

  it("reads no sources for a thread with no links", async () => {
    await render();
    expect(mocks.requested).toEqual([]);
  });
});

describe("a linked item whose project is not known", () => {
  beforeEach(() => {
    mocks.links = [link(ownSource, "fd-aaaaaa", "done")];
  });

  it("opens the right project once the mounted row's sources arrive", async () => {
    mocks.sources.mockReturnValue({ data: null, error: null });
    const view = await render();
    await click(row(view, "fd-aaaaaa"));
    expect(mocks.navigate).not.toHaveBeenCalled();

    await publish(listed({ sourceId: ownSource, projectId: itemOwner }));
    expect(row(view, "fd-aaaaaa").props.disabled).toBe(false);
    await click(row(view, "fd-aaaaaa"));
    expect(mocks.navigate.mock.lastCall?.[0].search.project).toBe("env-a:item-project");
  });

  it("says the project is unavailable once the mounted row's read fails", async () => {
    mocks.sources.mockReturnValue({ data: null, error: null });
    const view = await render();
    expect(rowText(view, "fd-aaaaaa")).toContain("Done");

    await publish({ data: null, error: "Work sources could not be read." });
    expect(rowText(view, "fd-aaaaaa")).toContain("Project unavailable");
  });

  it("does not open while the sources are being read, or guess the thread's project", async () => {
    mocks.sources.mockReturnValue({ data: null, error: null });
    const view = await render();

    expect(row(view, "fd-aaaaaa").props.disabled).toBe(true);
    expect(rowText(view, "fd-aaaaaa")).toContain("Done");
    await click(row(view, "fd-aaaaaa"));
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it.each<[string, SourcesView]>([
    ["no longer holds its source", listed({ sourceId: otherSource, projectId: itemOwner })],
    ["could not be read", { data: null, error: "Work sources could not be read." }],
  ])("says the project is unavailable when the list %s, and can still unlink", async (_, view) => {
    mocks.sources.mockReturnValue(view);
    mocks.setLink.mockResolvedValue({ _tag: "Success", value: undefined });
    const rendered = await render();

    expect(row(rendered, "fd-aaaaaa").props.disabled).toBe(true);
    expect(rowText(rendered, "fd-aaaaaa")).toContain("Project unavailable");
    await click(row(rendered, "fd-aaaaaa"));
    expect(mocks.navigate).not.toHaveBeenCalled();

    await click(unlink(rendered)[0]!);
    expect(mocks.setLink).toHaveBeenCalledWith({
      environmentId: envA,
      input: { ref: { sourceId: ownSource, itemId: "fd-aaaaaa" }, threadId, action: "unlink" },
    });
  });
});

describe("a linked item that has changed since it was linked", () => {
  const nowDone = (request: { input: { ref: { itemId: string } } }) =>
    request.input.ref.itemId === "fd-aaaaaa"
      ? {
          data: { key: "fd-aaaaaa", title: "Renamed fd-aaaaaa", status: "done" },
          error: null,
        }
      : { data: null, error: null };

  beforeEach(() => {
    mocks.links = [link(ownSource, "fd-aaaaaa", "todo")];
    mocks.sources.mockReturnValue(listed({ sourceId: ownSource, projectId: itemOwner }));
  });

  it("shows the item's current status and title, not the link's snapshot", async () => {
    mocks.detail.mockImplementation(nowDone);
    const view = await render();
    expect(rowText(view, "fd-aaaaaa")).toContain("Done");
    expect(rowText(view, "fd-aaaaaa")).not.toContain("To do");
    expect(rowText(view, "fd-aaaaaa")).toContain("Renamed fd-aaaaaa");
    expect(rowText(view, "fd-aaaaaa")).not.toContain("Title of fd-aaaaaa");
  });

  it.each<[string, object]>([
    ["is still being read", { data: null, error: null }],
    ["could not be read", { data: null, error: "Work item could not be read." }],
  ])("shows the snapshot while the item %s, then the item once read", async (_, unread) => {
    mocks.detail.mockReturnValue(unread);
    const view = await render();
    expect(rowText(view, "fd-aaaaaa")).toContain("To do");
    expect(rowText(view, "fd-aaaaaa")).toContain("Title of fd-aaaaaa");

    await publishDetail(nowDone);
    expect(rowText(view, "fd-aaaaaa")).toContain("Done");
    expect(rowText(view, "fd-aaaaaa")).toContain("Renamed fd-aaaaaa");
  });

  it("reads each linked item on its own", async () => {
    mocks.links = [link(ownSource, "fd-aaaaaa"), link(otherSource, "fd-bbbbbb")];
    mocks.detail.mockReturnValue({ data: null, error: null });
    await render(envB);
    expect(mocks.detail.mock.calls.map(([request]) => request)).toEqual(
      expect.arrayContaining([
        { environmentId: envB, input: { ref: { sourceId: ownSource, itemId: "fd-aaaaaa" } } },
        { environmentId: envB, input: { ref: { sourceId: otherSource, itemId: "fd-bbbbbb" } } },
      ]),
    );
  });

  it("puts the title on its own line, under the key and status", async () => {
    mocks.detail.mockImplementation(nowDone);
    const view = await render();
    const [lines] = row(view, "fd-aaaaaa").findAll(
      (node) => node.type === "span" && String(node.props.className).includes("flex-col"),
    );
    const [first, second] = lines!.children as Array<ReactTestInstance>;
    expect(textOf(first!)).toBe("fd-aaaaaaDone");
    expect(textOf(second!)).toBe("Renamed fd-aaaaaa");
  });

  it("lets the delivery's word win over the item's current status while it applies", async () => {
    mocks.detail.mockImplementation(nowDone);
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <LinkedWorkSection
          environmentId={envA}
          threadId={threadId}
          itemSignal={({ fallback }) => <>{mocks.signalWord ?? fallback}</>}
        />,
      );
    });
    views.push(view);
    expect(textOf(row(view, "fd-aaaaaa"))).toContain("Done");

    await act(async () => {
      mocks.signalWord = "Waiting on you";
      mocks.published += 1;
      for (const reader of mocks.readers) reader();
    });
    expect(textOf(row(view, "fd-aaaaaa"))).toContain("Waiting on you");
    expect(textOf(row(view, "fd-aaaaaa"))).not.toContain("Done");
  });
});

describe("an item signal", () => {
  // Names the delivery's word for one item and falls back to the Work status for the rest.
  const signal = ({
    environmentId,
    item,
    fallback,
  }: {
    environmentId: EnvironmentId;
    item: { ref: { itemId: string } };
    fallback?: ReactNode;
  }) => <>{environmentId === envA && item.ref.itemId === "fd-aaaaaa" ? "Blocked" : fallback}</>;

  it("shows what the signal says in place of the Work status, and the status where it says nothing", async () => {
    mocks.links = [link(ownSource, "fd-aaaaaa"), link(ownSource, "fd-bbbbbb", "done")];
    mocks.sources.mockReturnValue(listed({ sourceId: ownSource, projectId: itemOwner }));
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <LinkedWorkSection environmentId={envA} threadId={threadId} itemSignal={signal} />,
      );
    });
    views.push(view);

    expect(textOf(row(view, "fd-aaaaaa"))).toContain("Blocked");
    expect(textOf(row(view, "fd-aaaaaa"))).not.toContain("To do");
    expect(textOf(row(view, "fd-bbbbbb"))).toContain("Done");
    expect(textOf(row(view, "fd-bbbbbb"))).not.toContain("Blocked");
  });
});

describe("a narrow Work card", () => {
  it("never truncates the item's key; the badge and title give way first", async () => {
    mocks.links = [link(ownSource, "fd-aaaaaa", "todo")];
    mocks.sources.mockReturnValue(listed({ sourceId: ownSource, projectId: itemOwner }));
    const rendered = await render();

    const key = row(rendered, "fd-aaaaaa")
      .findAllByType("span")
      .find((span) => span.children[0] === "fd-aaaaaa")!;
    const truncating: Array<string> = [];
    for (let node: ReactTestInstance | null = key; node !== null; node = node.parent) {
      const className = node.props.className;
      if (typeof className === "string" && /\btruncate\b/.test(className)) {
        truncating.push(className);
      }
    }
    expect(truncating).toEqual([]);
    expect(key.props.className).toContain("shrink-0");
  });
});

describe("unlinking an item", () => {
  const failed = (message: string) => ({ _tag: "Failure", cause: Cause.fail(new Error(message)) });
  const succeeded = { _tag: "Success", value: undefined };
  const alerts = (view: ReactTestRenderer) =>
    view.root.findAll((node) => node.props.role === "alert" && typeof node.type === "string");

  beforeEach(() => {
    mocks.links = [link(ownSource, "fd-aaaaaa")];
    mocks.sources.mockReturnValue(listed({ sourceId: ownSource, projectId: itemOwner }));
  });

  it("says which item could not be unlinked and why, and keeps its row", async () => {
    mocks.setLink.mockResolvedValue(failed("The link is held by a running delivery."));
    const view = await render();

    await click(unlink(view)[0]!);
    const [alert] = alerts(view);
    expect(textOf(alert!)).toContain("Couldn't unlink fd-aaaaaa");
    expect(textOf(alert!)).toContain("The link is held by a running delivery.");
    expect(String(alert!.props.className)).toContain("text-destructive");
    expect(rowText(view, "fd-aaaaaa")).toContain("Title of fd-aaaaaa");
  });

  it("shows no alert when the unlink succeeds", async () => {
    mocks.setLink.mockResolvedValue(succeeded);
    const view = await render();

    await click(unlink(view)[0]!);
    expect(alerts(view)).toHaveLength(0);
  });

  it("clears the message on a new attempt, and keeps it cleared once that attempt succeeds", async () => {
    mocks.setLink.mockResolvedValueOnce(failed("Source offline."));
    const view = await render();
    await click(unlink(view)[0]!);
    expect(alerts(view)).toHaveLength(1);

    let settle!: (result: object) => void;
    mocks.setLink.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)));
    await click(unlink(view)[0]!);
    expect(alerts(view)).toHaveLength(0);

    await act(async () => settle(succeeded));
    expect(alerts(view)).toHaveLength(0);
  });
});
