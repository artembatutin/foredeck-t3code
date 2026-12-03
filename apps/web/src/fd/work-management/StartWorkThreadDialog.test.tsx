import { createElement, isValidElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  onOpenChange: vi.fn(),
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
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
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => createElement("button", props),
}));
vi.mock("../../components/ui/dialog", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    Dialog: (props: { children?: ReactNode; onOpenChange: (open: boolean) => void }) =>
      createElement("dialog", props),
    DialogDescription: passthrough,
    DialogFooter: passthrough,
    DialogHeader: passthrough,
    DialogPanel: passthrough,
    DialogPopup: passthrough,
    DialogTitle: passthrough,
  };
});
vi.mock("../../components/ui/select", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    Select: passthrough,
    SelectItem: passthrough,
    SelectPopup: passthrough,
    SelectTrigger: passthrough,
    SelectValue: passthrough,
  };
});
vi.mock("../../components/ui/textarea", () => ({ Textarea: () => null }));
vi.mock("../../components/ui/toggle-group", () => ({
  Toggle: ({ children }: { children?: ReactNode }) => children ?? null,
  ToggleGroup: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("../../state/entities", () => ({
  useProjects: () => [],
  useServerConfigs: () => new Map(),
}));
vi.mock("../../state/environments", () => ({ useEnvironmentProviders: () => new Map() }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.start }));
vi.mock("./shared", () => ({ workCommandError: () => "failed" }));
vi.mock("./state", () => ({
  useWorkWritable: () => true,
  workCommands: { startThread: "start-thread" },
}));

import { type StartWorkThreadAction, StartWorkThreadDialog } from "./StartWorkThreadDialog";

const target = {
  environmentId: EnvironmentId.make("env-a"),
  projectId: ProjectId.make("project-a"),
  item: {
    ref: {
      sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
      itemId: WorkItemId.make("fd-aaaaaa"),
    },
    kind: "markdown" as const,
    key: "fd-aaaaaa",
    title: "An item",
  },
  openThreadId: null,
};

// An action, like Factory's Deliver, whose run never settles.
const Deliver: StartWorkThreadAction = ({ disabled, run }) =>
  createElement(
    "button",
    { "data-testid": "deliver", disabled, onClick: () => void run(() => new Promise(() => {})) },
    "Deliver",
  );

let views: Array<ReactTestRenderer> = [];
const render = async () => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <StartWorkThreadDialog target={target} action={Deliver} onOpenChange={mocks.onOpenChange} />,
    );
  });
  views.push(view);
  return view;
};
const labelOf = (children: unknown): unknown =>
  isValidElement<{ children?: unknown }>(children) ? labelOf(children.props.children) : children;
const button = (view: ReactTestRenderer, label: string) =>
  view.root
    .findAllByType("button")
    .find((node) => labelOf(node.props.children) === label || node.children.includes(label));
const click = (node: ReactTestInstance) =>
  act(async () => {
    node.props.onClick();
  });

afterEach(async () => {
  await act(async () => {
    for (const view of views) view.unmount();
  });
  views = [];
  vi.resetAllMocks();
});

describe("starting an item another way", () => {
  it("leaves the Start thread label alone while holding every control", async () => {
    const view = await render();
    await click(view.root.findByProps({ "data-testid": "deliver" }));

    expect(button(view, "Starting...")).toBeUndefined();
    expect(button(view, "Start thread")?.props.disabled).toBe(true);
    expect(view.root.findByProps({ "data-testid": "deliver" }).props.disabled).toBe(true);
    expect(button(view, "Cancel")?.props.disabled).toBe(true);
    view.root.findByType("dialog").props.onOpenChange(false);
    expect(mocks.onOpenChange).not.toHaveBeenCalled();
  });

  it("says Starting... on the thread button while the thread starts", async () => {
    mocks.start.mockReturnValue(new Promise(() => {}));
    const view = await render();
    await click(button(view, "Start thread")!);

    expect(button(view, "Starting...")?.props.disabled).toBe(true);
    expect(view.root.findByProps({ "data-testid": "deliver" }).props.disabled).toBe(true);
  });
});
