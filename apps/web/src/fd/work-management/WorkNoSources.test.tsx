import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { createElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const project = {
  id: ProjectId.make("project-a"),
  environmentId: EnvironmentId.make("env-a"),
} as unknown as EnvironmentProject;

const host = vi.hoisted(() => ({ openSettings: vi.fn(), closed: vi.fn() }));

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
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { sources: [] }, error: null, isPending: false }),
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
  // A connection that may not change sources, where settings show the no-sources line.
  useWorkWritable: () => false,
  useWorkSupport: () => new Map(),
  useWorkStatusWorkflow: () => null,
  workCommands: { saveSource: "saveSource", setLink: "setLink" },
  workEnvironment: { sources: () => null, list: () => null },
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

const { WorkProjectMeta } = await import("./WorkProjectsPage");
const { WorkSourcesSettings } = await import("./WorkSourcesSettings");
const { LinkWorkItemDialog } = await import("./LinkWorkItemDialog");

const NO_SOURCES = "No Work sources. Add one in the project's settings.";

let view: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  host.openSettings.mockReset();
  host.closed.mockReset();
  vi.unstubAllGlobals();
});

const render = (element: ReactElement) => {
  act(() => {
    view = create(element);
  });
  return view!.root;
};
const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

describe("a project with no Work sources", () => {
  it("reads the same on the projects page", () => {
    const root = render(<WorkProjectMeta environmentLabel={null} sources={[]} sourcesRead />);
    expect(textOf(root)).toBe(NO_SOURCES);
  });

  it("reads the same in its Work sources settings", () => {
    const root = render(
      <WorkSourcesSettings project={project} serverConfig={null} environmentLabel="Local" />,
    );
    expect(textOf(root)).toContain(NO_SOURCES);
  });

  it("reads the same in Link work item, whose Add a source opens the project's settings", () => {
    // The dialog debounces its search on window timers; the unit environment has no window.
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    const root = render(
      <LinkWorkItemDialog
        threadRef={{ environmentId: project.environmentId, threadId: ThreadId.make("thread-a") }}
        projectId={project.id}
        onClose={host.closed}
      />,
    );
    expect(textOf(root)).toContain(NO_SOURCES);
    const add = root.find((node) => node.type === "button" && textOf(node) === "Add a source");
    act(() => add.props.onClick());
    expect(host.closed).toHaveBeenCalledTimes(1);
    expect(host.openSettings).toHaveBeenCalledWith(project, "work-sources");
  });
});
