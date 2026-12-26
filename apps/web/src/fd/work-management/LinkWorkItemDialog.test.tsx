import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const project = {
  id: ProjectId.make("project-a"),
  environmentId: EnvironmentId.make("env-a"),
} as unknown as EnvironmentProject;

const host = vi.hoisted(() => {
  const item = (key: string, name: string) => ({
    ref: { sourceId: "source-a", itemId: key },
    key,
    title: `${name} item`,
    status: "todo",
    nativeStatus: { name },
  });
  return {
    reads: {} as Record<string, { data?: unknown; error?: string | null }>,
    refresh: { sources: vi.fn(), list: vi.fn() } as Record<string, () => void>,
    openSettings: vi.fn(),
    closed: vi.fn(),
    items: [item("FD-1", "Backlog"), item("FD-2", "In Draft")],
    workflow: [
      { id: "1", name: "Backlog", status: "todo" },
      { id: "2", name: "In Draft", status: "todo" },
    ],
  };
});

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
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
vi.mock("@t3tools/client-runtime/fd/work-management", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/fd/work-management")>()),
  workSupport: () => ({
    sourceKinds: ["markdown"],
    closeOnMergeKinds: new Set(),
    features: new Set(),
  }),
}));
// Each query answers by what it reads: one source, and a list of two items of its workflow,
// unless a test sets what that read answers in `host.reads`.
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: { read: string } | null) => ({
    data:
      query?.read === "sources"
        ? { sources: [{ sourceId: "source-a", label: "Jira", kind: "jira" }] }
        : query?.read === "list"
          ? { items: host.items }
          : null,
    error: null,
    isPending: false,
    refresh: query === null ? () => {} : host.refresh[query.read],
    ...(query === null ? {} : host.reads[query.read]),
  }),
}));
vi.mock("../../state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../state/entities", () => ({
  useProject: () => project,
  useThreadShell: () => null,
  useQuietThreadShells: () => [],
}));
vi.mock("./projectSettingsLink", () => ({
  useOpenProjectSettings: () => host.openSettings,
}));
vi.mock("./state", () => ({
  useWorkReadable: () => true,
  useWorkWritable: () => true,
  useWorkSupport: () => new Map(),
  useWorkStatusWorkflow: () => host.workflow,
  workCommands: { saveSource: "saveSource", setLink: "setLink" },
  workEnvironment: { sources: () => ({ read: "sources" }), list: () => ({ read: "list" }) },
}));
vi.mock("../../components/settings/settingsLayout", () => ({
  SettingsRow: ({ title, children }: { title?: ReactNode; children?: ReactNode }) =>
    createElement("div", null, title, children),
  SettingsSection: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => createElement("button", props),
}));
vi.mock("../../components/ui/dialog", () => {
  const passthrough = ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children);
  return {
    Dialog: passthrough,
    DialogDescription: passthrough,
    DialogFooter: passthrough,
    DialogHeader: passthrough,
    DialogPanel: passthrough,
    DialogPopup: passthrough,
    DialogTitle: passthrough,
  };
});

const { LinkWorkItemDialog } = await import("./LinkWorkItemDialog");

let view: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  host.reads = {};
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const NO_SOURCES = "No Work sources. Add one in the project's settings.";

function renderDialog() {
  // The dialog debounces its search on window timers; the unit environment has no window.
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  act(() => {
    view = create(
      <LinkWorkItemDialog
        threadRef={{ environmentId: project.environmentId, threadId: ThreadId.make("thread-a") }}
        projectId={project.id}
        onClose={host.closed}
      />,
    );
  });
  return view!;
}

const text = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : text(child))).join("");
const has = (rendered: ReactTestRenderer, words: string) =>
  rendered.root.findAll((node) => typeof node.type === "string" && text(node) === words).length > 0;
const alerts = (rendered: ReactTestRenderer) =>
  rendered.root.findAll((node) => node.type === "p" && node.props.role === "alert").map(text);
const button = (rendered: ReactTestRenderer, words: string) =>
  rendered.root.findAll((node) => node.type === "button" && text(node) === words);

describe("Link work item", () => {
  it("marks each item's status as its source's workflow does, as the item's list row", () => {
    // The dialog debounces its search on window timers; the unit environment has no window.
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    act(() => {
      view = create(
        <LinkWorkItemDialog
          threadRef={{ environmentId: project.environmentId, threadId: ThreadId.make("thread-a") }}
          projectId={project.id}
          onClose={host.closed}
        />,
      );
    });
    const marks = view!.root
      .findAll((node) => node.type === "svg" && node.props["data-status-mark"] !== undefined)
      .map((node) => node.props["data-status-mark"] as string);
    expect(marks).toEqual(["draft", "draft-1"]);
  });

  it("says the sources could not be read, not that the project has none, and Retry reads them again", () => {
    host.reads.sources = { data: null, error: "The server is unreachable." };
    const rendered = renderDialog();

    expect(alerts(rendered)).toEqual(["The server is unreachable."]);
    expect(
      rendered.root.findAll((node) => node.type === "p" && node.props.role === "alert")[0]!.props
        .className,
    ).toContain("text-destructive");
    expect(button(rendered, "Add a source")).toHaveLength(0);
    expect(has(rendered, NO_SOURCES)).toBe(false);

    const [retry] = button(rendered, "Retry");
    act(() => retry!.props.onClick());
    expect(host.refresh.sources).toHaveBeenCalledTimes(1);
    expect(host.refresh.list).not.toHaveBeenCalled();
  });

  it("says the items could not be read instead of loading for good, and Retry reads them again", () => {
    host.reads.list = { data: null, error: "Jira did not answer." };
    const rendered = renderDialog();

    expect(alerts(rendered)).toEqual(["Jira did not answer."]);
    expect(has(rendered, "Loading items…")).toBe(false);

    const [retry] = button(rendered, "Retry");
    act(() => retry!.props.onClick());
    expect(host.refresh.list).toHaveBeenCalledTimes(1);
    expect(host.refresh.sources).not.toHaveBeenCalled();
  });

  it("still offers to add a source when the project has none", () => {
    host.reads.sources = { data: { sources: [] } };
    const rendered = renderDialog();

    expect(alerts(rendered)).toEqual([]);
    expect(button(rendered, "Retry")).toHaveLength(0);
    expect(has(rendered, NO_SOURCES)).toBe(true);
    expect(button(rendered, "Add a source")).toHaveLength(1);
  });
});
