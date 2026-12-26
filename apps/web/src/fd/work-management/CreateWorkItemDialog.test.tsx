import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type WorkItemSummary,
  type WorkSource,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  setEstimate: vi.fn(),
  createVersion: vi.fn(),
  toast: vi.fn(),
  features: new Set<string>(),
  types: { types: ["Story", "Bug"] } as { types: string[]; defaultType?: string },
  Select: ({ children }: { children?: ReactNode }) => children ?? null,
  VersionPicker: (_props: object) => null,
  LabelPicker: (_props: object) => null,
  PersonPicker: (_props: object) => null,
  Dialog: ({ children }: { children?: ReactNode; onOpenChange?: (open: boolean) => void }) =>
    children ?? null,
  DialogPopup: ({ children }: { children?: ReactNode; onKeyDown?: (event: object) => void }) =>
    children ?? null,
}));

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
vi.mock("../../components/ui/badge", () => ({
  Badge: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => createElement("button", props),
}));
vi.mock("../../components/ui/dialog", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    Dialog: mocks.Dialog,
    DialogDescription: passthrough,
    DialogFooter: passthrough,
    DialogHeader: passthrough,
    DialogPanel: passthrough,
    DialogPopup: mocks.DialogPopup,
    DialogTitle: ({ children }: { children?: ReactNode }) => createElement("h2", null, children),
  };
});
vi.mock("../../components/ui/input", () => ({
  Input: (props: object) => createElement("input", props),
}));
vi.mock("../../components/ui/label", () => ({
  Label: ({ children }: { children?: ReactNode }) => createElement("label", null, children),
}));
vi.mock("../../components/ui/select", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    Select: mocks.Select,
    SelectItem: passthrough,
    SelectPopup: passthrough,
    SelectTrigger: passthrough,
    SelectValue: passthrough,
  };
});
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => createElement("textarea", props),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: "create" | "update" | "setEstimate" | "createVersion") =>
    mocks[command],
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) => ({
    data: atom === null ? null : mocks.types,
    error: null,
  }),
}));
vi.mock("./shared", async (importOriginal) => ({
  WorkPriorityMark: (await importOriginal<typeof import("./shared")>()).WorkPriorityMark,
  workCommandError: () => "failed",
}));
vi.mock("./state", () => ({
  workCommands: {
    createItem: "create",
    updateItem: "update",
    setEstimate: "setEstimate",
    createVersion: "createVersion",
  },
  workEnvironment: { types: (key: unknown) => key },
  useWorkSupport: () => new Map([["env-a", { features: mocks.features }]]),
}));
vi.mock("./useWorkToasts", () => ({ useWorkToasts: () => ({ add: mocks.toast }) }));
vi.mock("./WorkLabelPicker", () => ({ WorkLabelPicker: mocks.LabelPicker }));
vi.mock("./WorkFixVersions", () => ({
  WorkVersionPicker: mocks.VersionPicker,
}));
vi.mock("./WorkItemFields", async (importOriginal) => {
  const fields = await importOriginal<typeof import("./WorkItemFields")>();
  return {
    PRIORITY_LABELS: {},
    WorkPersonPicker: mocks.PersonPicker,
    workPriorityChoices: fields.workPriorityChoices,
    workPriorityLabel: fields.workPriorityLabel,
  };
});

import { type CreateWorkItemAction, CreateWorkItemDialog } from "./CreateWorkItemDialog";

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

describe("the dialog's title", () => {
  it("reads New item, as the Work page's button that opens it", async () => {
    const view = await render(plain);
    const words = (node: ReactTestInstance | string): string =>
      typeof node === "string" ? node : node.children.map(words).join("");
    expect(words(view.root.findByType("h2"))).toBe("New item");
  });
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

describe("a new Jira item's type, fix versions and estimate", () => {
  const jira = {
    sourceId: WorkSourceId.make("9c2e4f5b-6a7d-4e8f-b091-a2b3c4d5e6f7"),
    label: "PROJ",
    kind: "jira",
    config: { kind: "jira", baseUrl: "https://acme.atlassian.net", projectKey: "PROJ" },
    capabilities: { fields: ["labels", "priority", "fixVersions"] },
  } as unknown as WorkSource;
  const ref = { sourceId: jira.sourceId, itemId: "PROJ-9" };
  const created = { ref, key: "PROJ-9", title: "Ship SSO" } as unknown as WorkItemSummary;
  const versioned = { ...created, fixVersions: ["2.0"] } as unknown as WorkItemSummary;

  const open = async (
    source: WorkSource,
    defaults?: { type?: string; fixVersion?: string },
    onCreated: (item: WorkItemSummary) => void = () => {},
    onOpenChange: (open: boolean) => void = () => {},
  ) => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <CreateWorkItemDialog
          environmentId={environmentId}
          projectId={projectId}
          source={source}
          defaults={defaults}
          onOpenChange={onOpenChange}
          onCreated={onCreated}
        />,
      );
    });
    views.push(view);
    return view;
  };
  const fieldLabels = (view: ReactTestRenderer) =>
    view.root
      .findAllByType("label")
      .map((node) =>
        typeof node.props.children === "string"
          ? node.props.children
          : node.props.children?.props?.children,
      );
  const picker = (view: ReactTestRenderer) => view.root.findAllByType(mocks.VersionPicker);
  const typeSelect = (view: ReactTestRenderer) =>
    view.root
      .findAllByType(mocks.Select)
      .find((node) =>
        (node.props.items as Array<{ value: string }>).some((item) => item.value === ""),
      );
  const inputEnding = (view: ReactTestRenderer, suffix: string) =>
    view.root.findAllByType("input").find((node) => String(node.props.id).endsWith(suffix))!;
  const fill = async (view: ReactTestRenderer) => {
    await act(async () => {
      inputEnding(view, "-title").props.onChange({ target: { value: "Ship SSO" } });
      typeSelect(view)!.props.onValueChange("Bug");
      picker(view)[0]!.props.onAdd("2.0");
      inputEnding(view, "-estimate").props.onChange({ target: { value: "1d 4h" } });
    });
  };
  const pressCreate = (view: ReactTestRenderer) =>
    act(async () => {
      view.root
        .findAllByType("button")
        .find((node) => node.props.children === "Create")!
        .props.onClick();
    });

  beforeEach(() => {
    mocks.features.clear();
    mocks.features.add("sources.types");
    mocks.features.add("items.time");
    mocks.types = { types: ["Story", "Bug"] };
  });

  it("names the default type first and lists the types in the Filter menu's order", async () => {
    mocks.types = { types: ["Epic", "Story", "Bug", "Business Case"], defaultType: "Story" };
    const view = await open(jira);
    expect(
      typeSelect(view)?.props.items.map((item: { value: string; label: string }) => [
        item.value,
        item.label,
      ]),
    ).toEqual([
      ["", "Story (default)"],
      ["Bug", "Bug"],
      ["Business Case", "Business Case"],
      ["Epic", "Epic"],
      ["Story", "Story"],
    ]);
  });

  it("marks the chosen priority and every priority it offers", async () => {
    const view = await open(jira);
    expect(
      view.root
        .findAll((node) => node.type === "svg" && node.props["data-priority-mark"] !== undefined)
        .map((node) => node.props["data-priority-mark"]),
    ).toEqual(["none", "none", "high", "medium", "low"]);
  });

  it("offers Type, Estimate and Fix versions on a Jira source only", async () => {
    const tracked = await open(jira);
    expect(fieldLabels(tracked)).toEqual(expect.arrayContaining(["Type", "Estimate"]));
    expect(typeSelect(tracked)?.props.items.map((item: { label: string }) => item.label)).toEqual([
      "Project default",
      "Bug",
      "Story",
    ]);
    expect(picker(tracked)).toHaveLength(1);

    const markdown = await open(templated);
    expect(fieldLabels(markdown)).not.toContain("Type");
    expect(fieldLabels(markdown)).not.toContain("Estimate");
    expect(typeSelect(markdown)).toBeUndefined();
    expect(picker(markdown)).toHaveLength(0);
  });

  it("starts with the list's one fix version and type chosen", async () => {
    const view = await open(jira, { fixVersion: "2.0", type: "Bug" });
    expect(picker(view)[0]?.props.current).toEqual(["2.0"]);
    expect(typeSelect(view)?.props.value).toBe("Bug");
  });

  it("creates with the chosen type, then writes the version and the estimate", async () => {
    mocks.create.mockResolvedValue({ _tag: "Success", value: created });
    mocks.update.mockResolvedValue({ _tag: "Success", value: versioned });
    mocks.setEstimate.mockResolvedValue({ _tag: "Success", value: undefined });
    const onCreated = vi.fn();
    const view = await open(jira, undefined, onCreated);
    await fill(view);
    await pressCreate(view);

    expect(mocks.create.mock.calls[0]?.[0].input.type).toBe("Bug");
    expect(mocks.update.mock.calls[0]?.[0].input).toEqual({
      ref,
      fixVersions: { add: ["2.0"], remove: [] },
    });
    expect(mocks.setEstimate.mock.calls[0]?.[0].input).toEqual({ ref, estimate: "1d 4h" });
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith(versioned);
  });

  it("keeps the item and says the estimate was not set when its write fails", async () => {
    mocks.create.mockResolvedValue({ _tag: "Success", value: created });
    mocks.update.mockResolvedValue({ _tag: "Success", value: versioned });
    mocks.setEstimate.mockResolvedValue({ _tag: "Failure" });
    const onCreated = vi.fn();
    const onOpenChange = vi.fn();
    const view = await open(jira, undefined, onCreated, onOpenChange);
    await fill(view);
    await pressCreate(view);

    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.toast.mock.calls[0]?.[0]).toMatchObject({
      type: "error",
      title: "PROJ-9 was created without its estimate",
      description: "failed",
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onCreated).toHaveBeenCalledWith(versioned);
  });

  describe("while it creates", () => {
    const deferred = <A,>() => {
      let resolve!: (value: A) => void;
      const promise = new Promise<A>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    };
    const afterCreate = vi.fn<(item: WorkItemSummary) => Promise<void>>();
    const finish = { label: "Create and deliver", labels: [], afterCreate };
    const Action: CreateWorkItemAction = ({ children }) => children(finish);
    const openWithAction = async (
      onOpenChange: (open: boolean) => void = () => {},
      onCreated: (item: WorkItemSummary) => void = () => {},
    ) => {
      let view!: ReactTestRenderer;
      await act(async () => {
        view = create(
          <CreateWorkItemDialog
            environmentId={environmentId}
            projectId={projectId}
            source={jira}
            action={Action}
            onOpenChange={onOpenChange}
            onCreated={onCreated}
          />,
        );
      });
      views.push(view);
      return view;
    };
    const buttons = (view: ReactTestRenderer) => view.root.findAllByType("button").slice(1);

    it("lets neither create button start another create until the first settles", async () => {
      const pending = deferred<unknown>();
      mocks.create.mockReturnValue(pending.promise);
      const view = await openWithAction();
      await fill(view);
      await act(async () => {
        buttons(view)[0]!.props.onClick();
      });

      expect(buttons(view).map((node) => node.props.disabled)).toEqual([true, true]);
      await act(async () => {
        for (const button of buttons(view)) button.props.onClick();
      });
      expect(mocks.create).toHaveBeenCalledTimes(1);

      await act(async () => {
        pending.resolve({ _tag: "Failure" });
      });
      expect(buttons(view).map((node) => node.props.disabled)).toEqual([false, false]);
    });

    it("closes as soon as the item exists, before its version, estimate and delivery settle", async () => {
      const versionWrite = deferred<unknown>();
      mocks.create.mockResolvedValue({ _tag: "Success", value: created });
      mocks.update.mockReturnValue(versionWrite.promise);
      mocks.setEstimate.mockResolvedValue({ _tag: "Success", value: undefined });
      afterCreate.mockResolvedValue(undefined);
      const onOpenChange = vi.fn();
      const onCreated = vi.fn();
      const view = await openWithAction(onOpenChange, onCreated);
      await fill(view);
      await act(async () => {
        buttons(view)[1]!.props.onClick();
      });

      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(onCreated).toHaveBeenCalledWith(versioned);
      expect(mocks.setEstimate).not.toHaveBeenCalled();
      expect(afterCreate).not.toHaveBeenCalled();

      await act(async () => {
        versionWrite.resolve({ _tag: "Success", value: versioned });
      });
      expect(mocks.setEstimate.mock.calls[0]?.[0].input).toEqual({ ref, estimate: "1d 4h" });
      expect(afterCreate).toHaveBeenCalledWith(versioned);
      expect(onOpenChange).toHaveBeenCalledTimes(1);
      expect(onCreated).toHaveBeenCalledTimes(1);
    });

    it("stays open with the error and the typed fields when the create fails", async () => {
      mocks.create.mockResolvedValue({ _tag: "Failure" });
      const onOpenChange = vi.fn();
      const onCreated = vi.fn();
      const view = await openWithAction(onOpenChange, onCreated);
      await fill(view);
      await pressCreate(view);

      expect(onOpenChange).not.toHaveBeenCalled();
      expect(onCreated).not.toHaveBeenCalled();
      expect(view.root.findAllByType("p").map((node) => node.props.children)).toContain("failed");
      expect(inputEnding(view, "-title").props.value).toBe("Ship SSO");
      expect(inputEnding(view, "-estimate").props.value).toBe("1d 4h");
      expect(buttons(view).map((node) => node.props.disabled)).toEqual([false, false]);
    });
  });

  it("refuses an estimate that is not a duration before creating anything", async () => {
    const view = await open(jira);
    await act(async () => {
      inputEnding(view, "-title").props.onChange({ target: { value: "Ship SSO" } });
      inputEnding(view, "-estimate").props.onChange({ target: { value: "soon" } });
    });
    await pressCreate(view);
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

describe("a new item's assignee", () => {
  const tracker = {
    sourceId: WorkSourceId.make("ad3f5a6c-7b8e-4f90-a1b2-c3d4e5f60718"),
    label: "PROJ",
    kind: "jira",
    config: { kind: "jira", baseUrl: "https://acme.atlassian.net", projectKey: "PROJ" },
    capabilities: { create: true, fields: ["assignee"], people: true },
  } as unknown as WorkSource;
  const markdown = {
    ...sourceOf("be4a6b7d-8c9f-4a01-b2c3-d4e5f6071829"),
    kind: "markdown",
    capabilities: { create: true, fields: ["assignee"], people: false },
  } as unknown as WorkSource;

  const open = async (
    source: WorkSource,
    defaults?: {
      assignee?: NonNullable<Parameters<typeof CreateWorkItemDialog>[0]["defaults"]>["assignee"];
    },
  ) => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <CreateWorkItemDialog
          environmentId={environmentId}
          projectId={projectId}
          source={source}
          defaults={defaults}
          onOpenChange={() => {}}
          onCreated={() => {}}
        />,
      );
    });
    views.push(view);
    return view;
  };
  const picker = (view: ReactTestRenderer) => view.root.findAllByType(mocks.PersonPicker);
  const createdInput = async (view: ReactTestRenderer) => {
    mocks.create.mockResolvedValue({ _tag: "Failure" });
    await act(async () => {
      view.root
        .findAllByType("input")
        .find((node) => String(node.props.id).endsWith("-title"))!
        .props.onChange({ target: { value: "Ship SSO" } });
    });
    await act(async () => {
      view.root
        .findAllByType("button")
        .find((node) => node.props.children === "Create")!
        .props.onClick();
    });
    return mocks.create.mock.calls.at(-1)?.[0].input;
  };

  it("starts as Me when the list is filtered to Me, and creates assigned to the user", async () => {
    const view = await open(tracker, { assignee: { kind: "me" } });
    expect(picker(view)).toHaveLength(1);
    expect(picker(view)[0]!.props.label).toBe("Me");
    const input = await createdInput(view);
    expect(input.assignToMe).toBe(true);
    expect(input).not.toHaveProperty("assignee");
  });

  it("starts as the list's one person in that person's source only", async () => {
    const person = { kind: "person", id: "acc-7", label: "Ada" } as const;
    const view = await open(tracker, { assignee: { ...person, sourceId: tracker.sourceId } });
    expect(picker(view)[0]!.props.label).toBe("Ada");
    expect((await createdInput(view)).assignee).toBe("acc-7");

    const elsewhere = await open(tracker, {
      assignee: { ...person, sourceId: WorkSourceId.make("cf5b7c8e-9d0a-4b12-83d4-e5f60718293a") },
    });
    expect(picker(elsewhere)[0]!.props.label).toBe("Default");
  });

  it("leaves the assignee to the tracker without a filter, and sends Unassigned as null", async () => {
    const view = await open(tracker);
    expect(picker(view)[0]!.props.label).toBe("Default");
    const input = await createdInput(view);
    expect(input).not.toHaveProperty("assignee");
    expect(input).not.toHaveProperty("assignToMe");

    const choices = picker(view)[0]!.props.choices as Array<{ key: string; onSelect: () => void }>;
    expect(choices.map((choice) => choice.key)).toEqual(["me", "unassigned"]);
    await act(async () => {
      choices.find((choice) => choice.key === "unassigned")!.onSelect();
    });
    expect(picker(view)[0]!.props.label).toBe("Unassigned");
    expect((await createdInput(view)).assignee).toBeNull();

    await act(async () => {
      picker(view)[0]!.props.onChoose({ id: "acc-9", label: "Grace" });
    });
    expect((await createdInput(view)).assignee).toBe("acc-9");
  });

  it("shows no Assignee field on a Markdown source and sends none", async () => {
    const view = await open(markdown, { assignee: { kind: "me" } });
    expect(picker(view)).toHaveLength(0);
    expect(view.root.findAllByType("label").map((node) => node.props.children)).not.toContain(
      "Assignee",
    );
    const input = await createdInput(view);
    expect(input).not.toHaveProperty("assignee");
    expect(input).not.toHaveProperty("assignToMe");
  });
});

describe("creating from the keyboard and keeping what was typed", () => {
  const titleInput = (view: ReactTestRenderer) =>
    view.root.findAllByType("input").find((node) => String(node.props.id).endsWith("-title"))!;
  const typeTitle = (view: ReactTestRenderer, text: string) =>
    act(async () => {
      titleInput(view).props.onChange({ target: { value: text } });
    });
  const key = (init: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }> = {}) => ({
    key: "Enter",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    nativeEvent: { isComposing: false },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...init,
  });
  const press = (handler: (event: object) => void, event: object) =>
    act(async () => {
      handler(event);
    });
  const button = (view: ReactTestRenderer, label: string) =>
    view.root
      .findAllByType("button")
      .find(
        (node) => node.props.children === label || node.props.children?.props?.children === label,
      )!;

  it("creates once with Enter in a filled title and not in an empty one", async () => {
    mocks.create.mockResolvedValue({ _tag: "Failure" });
    const view = await render(sourceOf("c1d2e3f4-0a1b-4c2d-8e3f-405162738495"));
    await press(titleInput(view).props.onKeyDown, key());
    expect(mocks.create).not.toHaveBeenCalled();

    await typeTitle(view, "Ship SSO");
    await press(titleInput(view).props.onKeyDown, key({ shiftKey: true }));
    expect(mocks.create).not.toHaveBeenCalled();
    await press(titleInput(view).props.onKeyDown, key());
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0]?.[0].input.title).toBe("Ship SSO");
  });

  it("creates with Cmd or Ctrl+Enter anywhere in the dialog, not with a bare Enter", async () => {
    mocks.create.mockResolvedValue({ _tag: "Failure" });
    const view = await render(sourceOf("d2e3f4a5-1b2c-4d3e-9f40-5162738495a6"));
    const popup = () => view.root.findByType(mocks.DialogPopup).props.onKeyDown!;
    await press(popup(), key({ metaKey: true, ctrlKey: true }));
    expect(mocks.create).not.toHaveBeenCalled();

    await typeTitle(view, "Ship SSO");
    await press(popup(), key());
    expect(mocks.create).not.toHaveBeenCalled();
    await press(popup(), key({ metaKey: true, ctrlKey: true }));
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("shows the shortcut beside Create", async () => {
    const view = await render(sourceOf("e3f4a5b6-2c3d-4e4f-a051-62738495a6b7"));
    const hint = view.root.findAll(
      (node) => typeof node.props.context === "string" && node.props.context.includes("Create"),
    );
    expect([hint[0]?.props.children].flat()).toContain(" to create");
  });

  it("keeps the title and description after Escape and empties them after a create", async () => {
    const source = sourceOf("f4a5b6c7-3d4e-4f50-b162-738495a6b7c8");
    const view = await render(source);
    await typeTitle(view, "Ship SSO");
    await type(view, "Log in with SSO");
    await act(async () => {
      view.root.findByType(mocks.Dialog).props.onOpenChange!(false);
    });
    await rerender(view, null);
    await rerender(view, source);
    expect(titleInput(view).props.value).toBe("Ship SSO");
    expect(description(view).props.value).toBe("Log in with SSO");

    const fresh = await render(source);
    expect(titleInput(fresh).props.value).toBe("Ship SSO");
    expect(description(fresh).props.value).toBe("Log in with SSO");

    mocks.create.mockResolvedValue({
      _tag: "Success",
      value: { ref: { sourceId: source.sourceId, itemId: "x" }, key: "X-1", title: "Ship SSO" },
    });
    await act(async () => {
      button(view, "Create").props.onClick();
    });
    await rerender(view, null);
    await rerender(view, source);
    expect(titleInput(view).props.value).toBe("");
    expect(description(view).props.value).toBe("");
  });

  it("forgets what was typed on Cancel, and keeps nothing for another source", async () => {
    const source = sourceOf("a5b6c7d8-4e5f-4061-8273-8495a6b7c8d9");
    const view = await render(source);
    await typeTitle(view, "Ship SSO");
    await act(async () => {
      view.root.findByType(mocks.Dialog).props.onOpenChange!(false);
    });
    await rerender(view, null);
    await rerender(view, plain);
    expect(titleInput(view).props.value).toBe("");

    await rerender(view, null);
    await rerender(view, source);
    expect(titleInput(view).props.value).toBe("Ship SSO");
    await act(async () => {
      button(view, "Cancel").props.onClick();
    });
    await rerender(view, null);
    await rerender(view, source);
    expect(titleInput(view).props.value).toBe("");
  });
});

describe("a new item's labels", () => {
  const labelled = {
    ...plain,
    capabilities: { fields: ["labels"] },
  } as unknown as WorkSource;
  const suggestions = new Map([
    ["android", 2],
    ["store", 1],
  ]);
  const open = async () => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <CreateWorkItemDialog
          environmentId={environmentId}
          projectId={projectId}
          source={labelled}
          labelSuggestions={suggestions}
          onOpenChange={() => {}}
          onCreated={() => {}}
        />,
      );
    });
    views.push(view);
    return view;
  };
  const labelPicker = (view: ReactTestRenderer) => view.root.findByType(mocks.LabelPicker);

  it("are picked from the source's carried labels, with no comma-separated text field", async () => {
    const view = await open();
    expect(labelPicker(view).props).toMatchObject({
      carried: suggestions,
      applied: [],
      canCreate: true,
    });
    expect(
      view.root
        .findAllByType("input")
        .filter((node) => node.props.placeholder === "Comma-separated"),
    ).toHaveLength(0);
  });

  it("creates the item with every label picked, a pasted pair included", async () => {
    mocks.create.mockResolvedValue({ _tag: "Failure" });
    const view = await open();
    await act(async () => {
      view.root.findByType("input").props.onChange({ target: { value: "Ship SSO" } });
      labelPicker(view).props.onAdd(["a", "b"]);
    });
    await act(async () => labelPicker(view).props.onAdd(["android"]));
    expect(labelPicker(view).props.applied).toEqual(["a", "b", "android"]);
    await act(async () => labelPicker(view).props.onRemove("b"));
    await act(async () => {
      view.root
        .findAllByType("button")
        .find((node) => node.props.children === "Create")!
        .props.onClick();
    });
    expect(mocks.create.mock.calls[0]?.[0].input.labels).toEqual(["a", "android"]);
  });
});
