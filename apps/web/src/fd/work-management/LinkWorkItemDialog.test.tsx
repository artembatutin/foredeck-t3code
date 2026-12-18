import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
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
    useMessages: () => gt.mFallback,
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
// Each query answers by what it reads: one source, and a list of two items of its workflow.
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
  useThreadShells: () => [],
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
  vi.unstubAllGlobals();
});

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
});
