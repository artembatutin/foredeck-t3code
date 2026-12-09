import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { type WorkSource, WorkSourceId } from "@t3tools/contracts/fd/work-management";

const mocks = vi.hoisted(() => ({ create: vi.fn() }));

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
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => createElement("button", props),
}));
vi.mock("../../components/ui/dialog", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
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
vi.mock("../../components/ui/input", () => ({
  Input: (props: object) => createElement("input", props),
}));
vi.mock("../../components/ui/label", () => ({
  Label: ({ children }: { children?: ReactNode }) => children ?? null,
}));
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
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => createElement("textarea", props),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.create }));
vi.mock("./shared", () => ({ workCommandError: () => "failed" }));
vi.mock("./state", () => ({ workCommands: { createItem: "create-item" } }));
vi.mock("./WorkItemFields", () => ({ PRIORITY_LABELS: {} }));

import { CreateWorkItemDialog } from "./CreateWorkItemDialog";

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const sourceOf = (id: string, itemTemplate?: string) =>
  ({
    sourceId: WorkSourceId.make(id),
    label: "Tasks",
    config: {
      kind: "markdown",
      directory: ".foredeck/work",
      autoStart: true,
      ...(itemTemplate === undefined ? {} : { itemTemplate }),
    },
    capabilities: { fields: [] },
  }) as unknown as WorkSource;
const templated = sourceOf("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4", "## Steps\n\n## Testing Notes");
const other = sourceOf("7a0c2d3f-4e5b-4c6d-9e7f-8091a2b3c4d5", "## Requirement");
const plain = sourceOf("8b1d3e4a-5f6c-4d7e-af80-91a2b3c4d5e6");

let views: Array<ReactTestRenderer> = [];
const element = (source: WorkSource | null) => (
  <CreateWorkItemDialog
    environmentId={environmentId}
    projectId={projectId}
    source={source}
    onOpenChange={() => {}}
    onCreated={() => {}}
  />
);
const render = async (source: WorkSource | null) => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(element(source));
  });
  views.push(view);
  return view;
};
const rerender = (view: ReactTestRenderer, source: WorkSource | null) =>
  act(async () => {
    view.update(element(source));
  });
const description = (view: ReactTestRenderer) => view.root.findByType("textarea");
const type = (view: ReactTestRenderer, text: string) =>
  act(async () => {
    description(view).props.onChange({ target: { value: text } });
  });

afterEach(async () => {
  await act(async () => {
    for (const view of views) view.unmount();
  });
  views = [];
  vi.resetAllMocks();
});

describe("a new item's description", () => {
  it("starts as the source's item template, and empty without one", async () => {
    expect(description(await render(templated)).props.value).toBe("## Steps\n\n## Testing Notes");
    expect(description(await render(plain)).props.value).toBe("");
  });

  it("swaps an untouched template on a source switch and keeps a typed description", async () => {
    const view = await render(templated);
    await rerender(view, other);
    expect(description(view).props.value).toBe("## Requirement");

    await type(view, "## Requirement\nLog in with SSO");
    await rerender(view, templated);
    expect(description(view).props.value).toBe("## Requirement\nLog in with SSO");
  });

  it("starts from the template again when reopened", async () => {
    const view = await render(templated);
    await type(view, "Draft");
    await rerender(view, null);
    await rerender(view, other);
    expect(description(view).props.value).toBe("## Requirement");
  });

  it("creates the item with the template it shows", async () => {
    mocks.create.mockResolvedValue({ _tag: "Failure" });
    const view = await render(templated);
    await act(async () => {
      view.root.findByType("input").props.onChange({ target: { value: "Ship SSO" } });
    });
    const create = view.root
      .findAllByType("button")
      .find((node) => node.props.children === "Create");
    await act(async () => {
      create!.props.onClick();
    });
    expect(mocks.create.mock.calls[0]?.[0].input.body).toBe("## Steps\n\n## Testing Notes");
  });
});
