import { cloneElement, isValidElement, type ReactNode, type Ref, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  beginWorkDraft,
  settleWorkDraft,
  workBoardColumns,
  workBoardLayout,
  type WorkItemHold,
  type WorkThreadDeliveryOf,
  workLocalDay,
  workRowMeta,
  workTimeStartedAt,
} from "@t3tools/client-runtime/fd/work-management";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import {
  type WorkItemDetail as WorkItemDetailValue,
  WorkItemId,
  type WorkItemSummary,
  type WorkSource,
  WorkSourceId,
  type WorkThreadLink,
  type WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";

// The detail view renders against stubs: real controls and data sources stay out of reach.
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
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
    cloneElement(render, {}, children),
  TooltipPopup: () => null,
}));
vi.mock("../../components/ui/button", () => ({
  Button: ({ render: _render, ...props }: { render?: unknown }) => <button {...props} />,
}));
vi.mock("../../components/ui/badge", () => ({
  Badge: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/input", () => ({ Input: (props: object) => <input {...props} /> }));
vi.mock("../../components/ui/menu", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Menu: Pass,
    MenuGroup: Pass,
    MenuGroupLabel: ({ children }: { children?: ReactNode }) => (
      <span data-group-label>{children}</span>
    ),
    MenuItem: ({
      children,
      onClick,
      "data-current": current,
    }: {
      children?: ReactNode;
      onClick?: () => void;
      "data-current"?: boolean;
    }) => (
      <button data-menu-item data-current={current} onClick={onClick}>
        {children}
      </button>
    ),
    MenuItemDetail: ({ children }: { children?: ReactNode }) => (
      <span data-unreachable>{children}</span>
    ),
    MenuPopup: Pass,
    MenuSeparator: () => null,
    MenuTrigger: ({
      children,
      disabled,
      "aria-busy": busy,
      ref,
      render,
    }: {
      children?: ReactNode;
      disabled?: boolean;
      "aria-busy"?: boolean;
      ref?: Ref<HTMLButtonElement>;
      render?: { props?: { "aria-label"?: string } };
    }) => (
      <button
        ref={ref}
        data-menu-trigger
        disabled={disabled}
        aria-busy={busy}
        aria-label={render?.props?.["aria-label"]}
      >
        {children}
      </button>
    ),
  };
});
vi.mock("../../components/ui/spinner", () => ({ Spinner: () => <span data-spinner /> }));
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => <textarea {...props} />,
}));
vi.mock("../../components/ui/toast", () => ({}));
vi.mock("../../composerDraftStore", () => ({ useComposerDraftStore: {} }));
vi.mock("../../hooks/useHandleNewThread", () => ({ useNewThreadHandler: () => vi.fn() }));
const threadShells = vi.hoisted(() => ({ current: [] as ReadonlyArray<unknown> }));
vi.mock("../../state/entities", () => ({
  useQuietThreadShells: () => threadShells.current,
  useAllEnvironmentShellsBootstrapped: () => true,
}));
// The source's items, as the Add link picker's search reads them: matched by key or title.
const sourceItems = vi.hoisted(() => ({ current: [] as Array<unknown> }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: { list?: { input: { search?: string } } } | null) => {
    if (atom?.list) {
      const search = (atom.list.input.search ?? "").toLowerCase();
      return {
        data: {
          items: (sourceItems.current as Array<WorkItemSummary>).filter((found) =>
            `${found.key} ${found.title}`.toLowerCase().includes(search),
          ),
        },
        error: null,
      };
    }
    return {
      data: shownItem,
      error: readFailure.error,
      isPending: readFailure.pending,
      refresh: readFailure.refresh,
    };
  },
}));
vi.mock("../../lib/utils", () => ({
  cn: (...names: unknown[]) => names.filter(Boolean).join(" "),
  isMacPlatform: () => true,
  randomUUID: () => "uuid",
}));
const atomCommand = vi.hoisted(() => vi.fn());
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => atomCommand }));
const readDetail = vi.hoisted(() => vi.fn());
vi.mock("../../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => readDetail }));
vi.mock("../../components/ui/alert-dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    AlertDialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div role="alertdialog">{children}</div> : null,
    AlertDialogClose: Pass,
    AlertDialogDescription: Pass,
    AlertDialogFooter: Pass,
    AlertDialogHeader: Pass,
    AlertDialogPopup: Pass,
    AlertDialogTitle: Pass,
  };
});
vi.mock("../../threadRoutes", () => ({}));
vi.mock("../list-rows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../list-rows")>()),
  FdRelativeTime: ({ at }: { at: string }) => <time dateTime={at}>4m ago</time>,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("./LinkThreadDialog", () => ({ LinkThreadDialog: () => null }));
vi.mock("./shared", async (importOriginal) => {
  const { WorkPriorityMark, WorkStatusMark } = await importOriginal<typeof import("./shared")>();
  return {
    SOURCE_KIND_LABELS: { markdown: "Markdown", jira: "Jira" },
    STATUS_LABELS: {
      todo: "To do",
      in_progress: "In progress",
      done: "Done",
      cancelled: "Cancelled",
    },
    WorkPriorityMark,
    WorkStatusBadge: () => null,
    WorkStatusMark,
  };
});
// The board renders here too, to compare a card's Move to with the panel's status menu.
vi.mock("@dnd-kit/core", () => ({
  DndContext: ({ children }: { children?: ReactNode }) => <>{children}</>,
  DragOverlay: () => null,
  KeyboardSensor: {},
  PointerSensor: {},
  pointerWithin: () => [],
  rectIntersection: () => [],
  useDraggable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => undefined,
    setActivatorNodeRef: () => undefined,
  }),
  useDroppable: () => ({ setNodeRef: () => undefined, isOver: false }),
  useSensor: () => ({}),
  useSensors: () => [],
}));
vi.mock("../../components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Dialog: () => null,
    DialogDescription: Pass,
    DialogFooter: Pass,
    DialogHeader: Pass,
    DialogPanel: Pass,
    DialogPopup: Pass,
    DialogTitle: Pass,
  };
});
vi.mock("../../localApi", () => ({ readLocalApi: () => null }));
vi.mock("./StartWorkThreadDialog", () => ({ StartWorkThreadDialog: () => null }));
// The item's source workflow, as its server read it; null where the read gave none.
const workflow = vi.hoisted(() => ({
  statuses: null as ReadonlyArray<{ id: string; name: string; status: string }> | null,
}));
vi.mock("./state", async () => {
  const { Atom } = await import("effect/reactivity");
  const noProposals = Atom.make(new Map());
  const workflowAtoms = new Map<unknown, unknown>();
  return {
    useWorkSupport: () =>
      new Map([["env", { features: new Set(["sources.workflow"]), sourceKinds: new Set() }]]),
    useWorkWritable: () => true,
    workCommands: {},
    workEnvironment: {
      detail: () => null,
      list: (target: unknown) => ({ list: target }),
      breakdownProposals: () => noProposals,
      workflows: ({ sourceIds }: { sourceIds: ReadonlyArray<string> }) => {
        const key = workflow.statuses;
        if (!workflowAtoms.has(key)) {
          workflowAtoms.set(
            key,
            Atom.make({
              statuses: new Map(sourceIds.map((sourceId) => [sourceId, workflow.statuses])),
              priorities: new Map(),
              waiting: false,
            }),
          );
        }
        return workflowAtoms.get(key);
      },
    },
  };
});
vi.mock("./WorkItemFields", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./WorkItemFields")>()),
  WorkItemFieldControls: () => null,
}));
// The real picker is a Combobox, driven in its browser tests; here its trigger opens a plain
// search input, its rows are plain buttons and what shows above them is rendered as given.
vi.mock("./WorkSearchPicker", () => ({
  WorkSearchPicker: ({
    triggerLabel,
    open,
    onOpenChange,
    above,
    rows,
    query,
    onQueryChange,
    onPick,
    inputLabel,
  }: {
    triggerLabel: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    above?: ReactNode;
    rows: ReadonlyArray<{ key: string; label: string; lead?: ReactNode; disabled?: boolean }>;
    query: string;
    onQueryChange: (query: string) => void;
    onPick: (row: unknown) => void;
    inputLabel: string;
  }) => (
    <div data-picker={triggerLabel} data-open={open}>
      <button onClick={() => onOpenChange(!open)}>{triggerLabel}</button>
      {open ? (
        <>
          {above}
          <input
            aria-label={inputLabel}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
          {rows.map((row) => (
            <button key={row.key} data-row={row.key} onClick={() => onPick(row)}>
              {row.lead}
              {row.label}
            </button>
          ))}
        </>
      ) : null}
    </div>
  ),
}));
vi.mock("./WorkMarkdown", () => ({
  WorkMarkdown: ({ fold = false }: { fold?: boolean }) => (
    <div data-work-markdown data-fold={fold} />
  ),
}));
vi.mock("./WorkFixVersions", () => ({
  WorkFixVersionsRow: ({ writable }: { writable: boolean }) => (
    <div data-fix-versions={writable ? "writable" : "read-only"} />
  ),
}));
const toastsAdded = vi.hoisted(() => vi.fn());
vi.mock("./useWorkToasts", () => ({ useWorkToasts: () => ({ add: toastsAdded }) }));
vi.mock("./removeWorkLabel", () => ({ removeWorkLabel: vi.fn() }));
// The picker itself is tested on its own; here it offers each suggested label as a button.
vi.mock("./WorkLabelPicker", () => ({
  WorkLabelPicker: ({
    carried,
    applied,
    onAdd,
  }: {
    carried: ReadonlyMap<string, number>;
    applied: ReadonlyArray<string>;
    onAdd: (labels: ReadonlyArray<string>) => void;
  }) => (
    <div data-label-picker data-applied={applied.join(",")}>
      {[...carried.keys()].map((label) => (
        <button key={label} data-suggested-label onClick={() => onAdd([label])}>
          {label}
        </button>
      ))}
    </div>
  ),
}));
import { WorkBoard } from "./WorkBoard";
import { DraftConflict, WorkItemDetail, type WorkItemSection } from "./WorkItemDetail";
import { useWorkTextDrafts } from "./textDraft";

// Unsaved title and description edits outlive a panel, so each test starts without any.
afterEach(() => useWorkTextDrafts.setState({ byKey: {} }));

const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};
let shownItem: WorkItemDetailValue | null = null;
/** The detail read's state besides its data: a failure, a read in flight, and how to read again. */
const readFailure = {
  error: null as string | null,
  pending: false,
  refresh: vi.fn(),
};
const summary = (revision: string) =>
  ({ ref, key: "fd-7k3qa2", title: "Ship", revision }) as unknown as WorkItemSummary;
const labelOf = (children: unknown) =>
  isValidElement<{ children?: unknown }>(children) ? children.props.children : children;
const reapplyButton = (view: ReactTestRenderer) =>
  view.root.findAll(
    (node) => node.type === "button" && labelOf(node.props.children) === "Reapply my edit",
  )[0]!;

it("offers Reapply once a newer version shows, even one past the version the conflict named", async () => {
  // Edited at r1; the save came back stale naming r2.
  const draft = settleWorkDraft(beginWorkDraft("title", summary("r1")), {
    _tag: "stale",
    current: summary("r2"),
    message: "stale",
  })!;
  const onReapply = vi.fn();
  const panel = (revision: string) => (
    <DraftConflict
      draft={draft}
      item={summary(revision)}
      current="Shipped elsewhere"
      onReapply={onReapply}
      onDiscard={vi.fn()}
    />
  );
  let view!: ReactTestRenderer;
  // The cached item is still the one the draft started from: nothing to reapply onto yet.
  await act(async () => {
    view = create(panel("r1"));
  });
  expect(reapplyButton(view).props.disabled).toBe(true);
  // Another edit landed before the reload, so the item shows r3 rather than r2.
  await act(async () => view.update(panel("r3")));
  expect(reapplyButton(view).props.disabled).toBe(false);
  await act(async () => reapplyButton(view).props.onClick());
  expect(onReapply).toHaveBeenCalledWith("r3");
  await act(async () => view.unmount());
});

const detailItem = (overrides: Partial<WorkItemDetailValue> = {}) =>
  ({
    ref,
    kind: "markdown",
    key: "fd-7k3qa2",
    title: "Ship",
    status: "todo",
    nativeStatus: null,
    blocked: false,
    priority: null,
    labels: [],
    assignee: null,
    parent: null,
    blockedBy: [],
    url: null,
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
    capabilities: {
      create: true,
      statuses: ["todo", "in_progress", "done"],
      fields: ["title", "body", "labels", "parent", "blockedBy"],
      comments: "add",
      transitions: false,
      people: false,
    },
    ...overrides,
  }) as WorkItemDetailValue;

const detail = (itemSection?: WorkItemSection, labelSuggestions?: ReadonlyMap<string, number>) => (
  <WorkItemDetail
    environmentId={EnvironmentId.make("env")}
    projectId={ProjectId.make("project")}
    itemRef={ref}
    itemSection={itemSection}
    labelSuggestions={labelSuggestions}
    onClose={vi.fn()}
  />
);
const renderDetail = async (
  item: WorkItemDetailValue,
  itemSection?: WorkItemSection,
  labelSuggestions?: ReadonlyMap<string, number>,
) => {
  shownItem = item;
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(detail(itemSection, labelSuggestions));
  });
  return view;
};
const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
/** The status kinds and priorities the marks under `root` show, in order. */
const statusMarks = (root: ReactTestInstance) =>
  root
    .findAll((node) => node.type === "svg" && node.props["data-status-mark"] !== undefined)
    .map((node) => node.props["data-status-mark"] as string);
const priorityMarks = (root: ReactTestInstance) =>
  root
    .findAll((node) => node.type === "svg" && node.props["data-priority-mark"] !== undefined)
    .map((node) => node.props["data-priority-mark"] as string);
const buttonsNamed = (root: ReactTestInstance, name: string) =>
  root.findAll((node) => node.type === "button" && textOf(node) === name);
const section = (view: ReactTestRenderer, label: string) =>
  view.root.find((node) => node.type === "section" && node.props["aria-label"] === label);
/** Whether `node` is a Relationships row labelled `label`: Parent, Blocked by or Blocking. */
const isRelationRow = (node: ReactTestInstance, label: string) => {
  const first = node.children[0];
  return (
    node.type === "div" &&
    first !== undefined &&
    typeof first !== "string" &&
    first.type === "span" &&
    textOf(first) === label
  );
};
const relationRow = (view: ReactTestRenderer, label: string) =>
  section(view, "Relationships").find((node) => isRelationRow(node, label));
const rowLabels = (view: ReactTestRenderer) =>
  ["Parent", "Blocked by", "Blocking"].filter(
    (label) =>
      section(view, "Relationships").findAll((node) => isRelationRow(node, label)).length > 0,
  );
/** The remove controls under `root`, by their labels. */
const removeButtons = (root: ReactTestInstance) =>
  root
    .findAll(
      (node) =>
        node.type === "button" && String(node.props["aria-label"] ?? "").startsWith("Remove "),
    )
    .map((node) => node.props["aria-label"] as string);
const picker = (view: ReactTestRenderer) =>
  view.root.find((node) => node.type === "div" && node.props["data-picker"] === "Add link");

const sectionsNamed = (view: ReactTestRenderer, label: string) =>
  view.root.findAll((node) => node.type === "section" && node.props["aria-label"] === label);
/** The heading row of a panel section: its title, status and actions. */
const headingRow = (view: ReactTestRenderer, label: string) =>
  section(view, label).children[0] as ReactTestInstance;

describe("an unsaved description", () => {
  const otherRef = { sourceId: ref.sourceId, itemId: WorkItemId.make("fd-bbbbbb") };
  /** Opens an item in a fresh panel, as the page does when the selected item changes. */
  const open = async (item: WorkItemDetailValue) => {
    shownItem = item;
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <WorkItemDetail
          environmentId={EnvironmentId.make("env")}
          projectId={ProjectId.make("project")}
          itemRef={item.ref}
          onClose={vi.fn()}
        />,
      );
    });
    return view;
  };
  const descriptionField = (view: ReactTestRenderer) =>
    view.root.findAll(
      (node) => node.type === "textarea" && node.props["aria-label"] === "Description",
    );
  const startEditing = (view: ReactTestRenderer) =>
    act(async () => buttonsNamed(headingRow(view, "Description"), "Edit")[0]!.props.onClick());
  const typeDescription = (view: ReactTestRenderer, value: string) =>
    act(async () => descriptionField(view)[0]!.props.onChange({ target: { value } }));

  beforeEach(() => atomCommand.mockReset());

  it("survives opening another item and coming back, and is gone after Cancel", async () => {
    let view = await open(detailItem({ body: "Old" }));
    await startEditing(view);
    await typeDescription(view, "Half-written plan");
    await act(async () => view.unmount());

    view = await open(detailItem({ ref: otherRef, key: "fd-bbbbbb", body: "Other" }));
    expect(descriptionField(view)).toHaveLength(0);
    await act(async () => view.unmount());

    view = await open(detailItem({ body: "Old" }));
    expect(descriptionField(view)[0]?.props.value).toBe("Half-written plan");
    expect(buttonsNamed(view.root, "Save")).toHaveLength(1);
    await act(async () => buttonsNamed(view.root, "Cancel")[0]!.props.onClick());
    expect(descriptionField(view)).toHaveLength(0);
    await act(async () => view.unmount());

    view = await open(detailItem({ body: "Old" }));
    expect(descriptionField(view)).toHaveLength(0);
    await act(async () => view.unmount());
  });

  it("saves a kept draft against the revision it started from, then forgets it", async () => {
    let view = await open(detailItem({ body: "Old", revision: "r1" }));
    await startEditing(view);
    await typeDescription(view, "New plan");
    await act(async () => view.unmount());

    // The item changed elsewhere meanwhile; the draft still guards the version it was written on.
    view = await open(detailItem({ body: "Old", revision: "r2" }));
    atomCommand.mockResolvedValueOnce({
      _tag: "Success",
      value: { ...detailItem({ body: "New plan", revision: "r3" }) },
    });
    await act(async () => buttonsNamed(view.root, "Save")[0]!.props.onClick());
    expect(atomCommand).toHaveBeenCalledWith({
      environmentId: "env",
      input: { ref, body: "New plan", expectedRevision: "r1" },
    });
    expect(descriptionField(view)).toHaveLength(0);
    await act(async () => view.unmount());

    view = await open(detailItem({ body: "New plan", revision: "r3" }));
    expect(descriptionField(view)).toHaveLength(0);
    await act(async () => view.unmount());
  });

  it("is not kept when it changes nothing", async () => {
    let view = await open(detailItem({ body: "Old" }));
    await startEditing(view);
    await typeDescription(view, "Old");
    await act(async () => view.unmount());
    expect(useWorkTextDrafts.getState().byKey).toEqual({});

    view = await open(detailItem({ body: "Old" }));
    expect(descriptionField(view)).toHaveLength(0);
    await act(async () => view.unmount());
  });
});

it("shows only an Add link button on the Description's heading row with no relationships", async () => {
  const view = await renderDetail(detailItem());
  expect(sectionsNamed(view, "Relationships")).toHaveLength(0);
  expect(buttonsNamed(headingRow(view, "Description"), "Add link")).toHaveLength(1);
  expect(buttonsNamed(view.root, "Add link")).toHaveLength(1);
  await act(async () =>
    buttonsNamed(headingRow(view, "Description"), "Add link")[0]!.props.onClick(),
  );
  // Relationships takes over with its picker open, for the first link.
  expect(sectionsNamed(view, "Relationships")).toHaveLength(1);
  expect(buttonsNamed(headingRow(view, "Description"), "Add link")).toHaveLength(0);
  expect(picker(view).props["data-open"]).toBe(true);
  // Closed with nothing added, it goes back to the button on the Description's row.
  await act(async () => buttonsNamed(picker(view), "Add link")[0]!.props.onClick());
  expect(sectionsNamed(view, "Relationships")).toHaveLength(0);
  expect(buttonsNamed(headingRow(view, "Description"), "Add link")).toHaveLength(1);
  await act(async () => view.unmount());
});

it("keeps Relationships, with its add button, while the item has children", async () => {
  const view = await renderDetail(
    detailItem({
      children: [
        {
          itemId: WorkItemId.make("fd-bbbbbb"),
          key: "fd-bbbbbb",
          title: "Write docs",
          status: "todo",
        },
      ],
    }),
  );
  expect(buttonsNamed(section(view, "Relationships"), "Add link")).toHaveLength(1);
  expect(buttonsNamed(headingRow(view, "Description"), "Add link")).toHaveLength(0);
  await act(async () => view.unmount());
});

it("names the item's children Sub-items in Relationships, before the first child", async () => {
  const view = await renderDetail(
    detailItem({
      children: [
        {
          itemId: WorkItemId.make("fd-bbbbbb"),
          key: "fd-bbbbbb",
          title: "Write docs",
          status: "todo",
        },
        {
          itemId: WorkItemId.make("fd-eeeeee"),
          key: "fd-eeeeee",
          title: "Ship it",
          status: "done",
        },
      ],
    }),
  );
  const text = textOf(section(view, "Relationships"));
  expect(text.split("Sub-items")).toHaveLength(2);
  expect(text.indexOf("Sub-items")).toBeLessThan(text.indexOf("fd-bbbbbb"));
  expect(text.indexOf("fd-bbbbbb")).toBeLessThan(text.indexOf("fd-eeeeee"));
  await act(async () => view.unmount());
});

it("shows no Sub-items label for an item without children", async () => {
  const view = await renderDetail(detailItem({ blockedBy: [WorkItemId.make("fd-aaaaaa")] }));
  expect(textOf(section(view, "Relationships"))).not.toContain("Sub-items");
  await act(async () => view.unmount());
});

it("folds a long description, as comments fold", async () => {
  const view = await renderDetail(
    detailItem({ body: Array.from({ length: 40 }, (_, line) => `Line ${line}`).join("\n") }),
  );
  const [markdown] = section(view, "Description").findAll(
    (node) => node.type === "div" && node.props["data-work-markdown"] !== undefined,
  );
  expect(markdown?.props["data-fold"]).toBe(true);
  await act(async () => view.unmount());
});

it("gives only the item's present relations a row", async () => {
  const view = await renderDetail(detailItem({ blockedBy: [WorkItemId.make("fd-aaaaaa")] }));
  expect(rowLabels(view)).toEqual(["Blocked by"]);
  await act(async () => view.unmount());
  const both = await renderDetail(
    detailItem({ parent: WorkItemId.make("fd-cccccc"), blockedBy: [WorkItemId.make("fd-aaaaaa")] }),
  );
  expect(rowLabels(both)).toEqual(["Parent", "Blocked by"]);
  expect(buttonsNamed(section(both, "Relationships"), "Add link")).toHaveLength(1);
  await act(async () => both.unmount());
});

it("opens a child of the item from its row in Relationships", async () => {
  const onOpenItem = vi.fn();
  shownItem = detailItem({
    children: [
      {
        itemId: WorkItemId.make("fd-bbbbbb"),
        key: "fd-bbbbbb",
        title: "Write docs",
        status: "todo",
      },
    ],
  });
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkItemDetail
        environmentId={EnvironmentId.make("env")}
        projectId={ProjectId.make("project")}
        itemRef={ref}
        onOpenItem={onOpenItem}
        onClose={vi.fn()}
      />,
    );
  });
  const [row] = buttonsNamed(section(view, "Relationships"), "fd-bbbbbb Write docs");
  await act(async () => row!.props.onClick());
  expect(onOpenItem).toHaveBeenCalledWith({
    sourceId: ref.sourceId,
    itemId: WorkItemId.make("fd-bbbbbb"),
  });
  await act(async () => view.unmount());
});

it("shows done blockers as chips with their status that open the item, and no empty Parent row", async () => {
  const onOpenItem = vi.fn();
  const blockers = [WorkItemId.make("fd-h6e1n3"), WorkItemId.make("fd-web5z8")];
  shownItem = detailItem({
    blockedBy: blockers,
    related: blockers.map((itemId) => ({ itemId, key: itemId, status: "done" as const })),
  });
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkItemDetail
        environmentId={EnvironmentId.make("env")}
        projectId={ProjectId.make("project")}
        itemRef={ref}
        onOpenItem={onOpenItem}
        onClose={vi.fn()}
      />,
    );
  });
  const relationships = section(view, "Relationships");
  expect(textOf(relationships)).not.toContain("None");
  expect(rowLabels(view)).toEqual(["Blocked by"]);
  expect(buttonsNamed(relationships, "Add link")).toHaveLength(1);
  const chips = blockers.map((key) => buttonsNamed(relationships, key)[0]!);
  expect(chips.map((chip) => statusMarks(chip))).toEqual([["done"], ["done"]]);
  await act(async () => chips[1]!.props.onClick());
  expect(onOpenItem).toHaveBeenCalledWith({ sourceId: ref.sourceId, itemId: blockers[1] });
  await act(async () => view.unmount());
});

it("shows a blocker the read gave no status for, and an item this one blocks, as chips", async () => {
  const onOpenItem = vi.fn();
  shownItem = detailItem({
    blockedBy: [WorkItemId.make("fd-aaaaaa")],
    blocking: [WorkItemId.make("fd-st0013")],
    related: [{ itemId: WorkItemId.make("fd-st0013"), key: "fd-st0013", status: "in_progress" }],
    capabilities: { ...detailItem().capabilities, fields: ["title", "body"] },
  });
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkItemDetail
        environmentId={EnvironmentId.make("env")}
        projectId={ProjectId.make("project")}
        itemRef={ref}
        onOpenItem={onOpenItem}
        onClose={vi.fn()}
      />,
    );
  });
  const relationships = section(view, "Relationships");
  const [blocker] = buttonsNamed(relationships, "fd-aaaaaa");
  expect(statusMarks(blocker!)).toEqual([]);
  const [blocked] = buttonsNamed(relationships, "fd-st0013");
  expect(statusMarks(blocked!)).toEqual(["progress-1/2"]);
  await act(async () => blocked!.props.onClick());
  expect(onOpenItem).toHaveBeenCalledWith({
    sourceId: ref.sourceId,
    itemId: WorkItemId.make("fd-st0013"),
  });
  expect(buttonsNamed(relationships, "Add link")).toHaveLength(0);
  expect(removeButtons(relationships)).toEqual([]);
  await act(async () => view.unmount());
});

const initiative = {
  key: "INIT-1",
  title: "Revenue initiative",
  status: "todo",
  url: "https://acme.atlassian.net/browse/INIT-1",
  inSource: false,
} as const;

it("shows a parent without a summary as its key's chip", async () => {
  const markdown = await renderDetail(detailItem({ parent: WorkItemId.make("fd-cccccc") }));
  expect(textOf(relationRow(markdown, "Parent"))).toBe("Parentfd-cccccc");
  await act(async () => markdown.unmount());
});

it("shows a parent's key and title, opening one elsewhere by its URL", async () => {
  const view = await renderDetail(
    detailItem({ parent: WorkItemId.make("INIT-1"), parentSummary: initiative }),
  );
  const link = relationRow(view, "Parent").find((node) => node.type === "a");
  expect(link.props.href).toBe(initiative.url);
  expect(textOf(link)).toBe("INIT-1 Revenue initiative");
  expect(removeButtons(relationRow(view, "Parent"))).toEqual(["Remove parent INIT-1"]);
  await act(async () => view.unmount());
});

it("opens a read-only parent of the item's own source in Work", async () => {
  const onOpenItem = vi.fn();
  const parent = WorkItemId.make("fd-dddddd");
  shownItem = detailItem({
    parent,
    parentSummary: { ...initiative, key: "fd-dddddd", url: null, inSource: true },
    capabilities: { ...detailItem().capabilities, fields: ["title", "body"] },
  });
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkItemDetail
        environmentId={EnvironmentId.make("env")}
        projectId={ProjectId.make("project")}
        itemRef={ref}
        onOpenItem={onOpenItem}
        onClose={vi.fn()}
      />,
    );
  });
  const [row] = buttonsNamed(section(view, "Relationships"), "fd-dddddd Revenue initiative");
  await act(async () => row!.props.onClick());
  expect(onOpenItem).toHaveBeenCalledWith({ sourceId: ref.sourceId, itemId: parent });
  await act(async () => view.unmount());
});

describe("links added by search and removed from their chips", () => {
  const found = (itemId: string, title: string, revision = "r1") =>
    ({
      ref: { sourceId: ref.sourceId, itemId: WorkItemId.make(itemId) },
      key: itemId,
      title,
      status: "todo",
      nativeStatus: null,
      parent: null,
      blockedBy: [],
      revision,
    }) as unknown as WorkItemSummary;
  const blocker = WorkItemId.make("fd-aaaaaa");
  const other = WorkItemId.make("fd-bbbbbb");
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    atomCommand.mockReset();
    readDetail.mockReset();
    sourceItems.current = [
      found("fd-7k3qa2", "Ship"),
      found("fd-aaaaaa", "Old blocker"),
      found("fd-bbbbbb", "Write docs"),
      found("fd-cccccc", "Fix login"),
    ];
  });
  afterEach(() => {
    vi.useRealTimers();
    sourceItems.current = [];
  });

  const openPicker = async (view: ReactTestRenderer) =>
    act(async () => buttonsNamed(picker(view), "Add link")[0]!.props.onClick());
  const chooseKind = async (view: ReactTestRenderer, kind: string) =>
    act(async () =>
      picker(view)
        .find(
          (node) => node.type === "button" && node.props.role === "radio" && textOf(node) === kind,
        )
        .props.onClick(),
    );
  const kinds = (view: ReactTestRenderer) =>
    picker(view)
      .findAll((node) => node.type === "button" && node.props.role === "radio")
      .map((node) => textOf(node));
  const type = async (view: ReactTestRenderer, text: string) => {
    await act(async () =>
      picker(view)
        .findByType("input")
        .props.onChange({ target: { value: text } }),
    );
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
  };
  const resultRows = (view: ReactTestRenderer) =>
    picker(view).findAll((node) => node.type === "button" && node.props["data-row"] !== undefined);

  it("lists the item matching part of a title under Blocked by and adds it to the blockers kept", async () => {
    const view = await renderDetail(detailItem({ blockedBy: [blocker] }));
    await openPicker(view);
    expect(kinds(view)).toEqual(["Parent", "Blocked by", "Blocking"]);
    // Neither the item itself nor its present blocker is offered.
    expect(resultRows(view).map((row) => row.props["data-row"])).toEqual([
      "fd-bbbbbb",
      "fd-cccccc",
    ]);
    await type(view, "docs");
    const rows = resultRows(view);
    expect(rows.map((row) => textOf(row))).toEqual(["fd-bbbbbbWrite docs"]);
    expect(statusMarks(rows[0]!)).toHaveLength(1);
    atomCommand.mockResolvedValueOnce({
      _tag: "Success",
      value: { ...found("fd-7k3qa2", "Ship", "r2"), parent: null, blockedBy: [blocker, other] },
    });
    await act(async () => rows[0]!.props.onClick());
    expect(atomCommand).toHaveBeenCalledWith({
      environmentId: "env",
      input: { ref, blockedBy: [blocker, other], expectedRevision: "r1" },
    });
    // The picker stays open for the next link, which builds on the one just written.
    expect(picker(view).props["data-open"]).toBe(true);
    await type(view, "");
    expect(resultRows(view).map((row) => row.props["data-row"])).toEqual(["fd-cccccc"]);
    atomCommand.mockResolvedValueOnce({ _tag: "Success", value: found("fd-7k3qa2", "Ship", "r3") });
    await act(async () => resultRows(view)[0]!.props.onClick());
    expect(atomCommand).toHaveBeenLastCalledWith({
      environmentId: "env",
      input: {
        ref,
        blockedBy: [blocker, other, WorkItemId.make("fd-cccccc")],
        expectedRevision: "r2",
      },
    });
    await act(async () => view.unmount());
  });

  it("replaces the parent with the one picked, never offering the present one", async () => {
    const view = await renderDetail(detailItem({ parent: blocker }));
    await openPicker(view);
    await chooseKind(view, "Parent");
    expect(resultRows(view).map((row) => row.props["data-row"])).toEqual([
      "fd-bbbbbb",
      "fd-cccccc",
    ]);
    atomCommand.mockResolvedValueOnce({ _tag: "Success", value: found("fd-7k3qa2", "Ship", "r2") });
    await act(async () => resultRows(view)[0]!.props.onClick());
    expect(atomCommand).toHaveBeenCalledWith({
      environmentId: "env",
      input: { ref, parent: other, expectedRevision: "r1" },
    });
    await act(async () => view.unmount());
  });

  it("removes one of two blockers from its chip, writing the other alone", async () => {
    const view = await renderDetail(detailItem({ blockedBy: [blocker, other] }));
    const row = relationRow(view, "Blocked by");
    expect(removeButtons(row)).toEqual(["Remove blocker fd-aaaaaa", "Remove blocker fd-bbbbbb"]);
    const remove = row.find(
      (node) => node.type === "button" && node.props["aria-label"] === "Remove blocker fd-aaaaaa",
    );
    // Hidden from a pointer until the chip is hovered; shown on keyboard focus.
    expect(String(remove.props.className).split(" ")).toEqual(
      expect.arrayContaining([
        "pointer-fine:opacity-0",
        "pointer-fine:group-hover/chip:opacity-100",
        "pointer-fine:focus-visible:opacity-100",
      ]),
    );
    atomCommand.mockResolvedValueOnce({ _tag: "Success", value: found("fd-7k3qa2", "Ship", "r2") });
    await act(async () => remove.props.onClick());
    expect(atomCommand).toHaveBeenCalledTimes(1);
    expect(atomCommand).toHaveBeenCalledWith({
      environmentId: "env",
      input: { ref, blockedBy: [other], expectedRevision: "r1" },
    });
    await act(async () => view.unmount());
  });

  it("says why beside the row when a write fails, leaving the links as they were", async () => {
    const view = await renderDetail(detailItem({ blockedBy: [blocker, other] }));
    atomCommand.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new Error("Jira refused the link.")),
    });
    await act(async () =>
      relationRow(view, "Blocked by")
        .find(
          (node) =>
            node.type === "button" && node.props["aria-label"] === "Remove blocker fd-aaaaaa",
        )
        .props.onClick(),
    );
    const relationships = section(view, "Relationships");
    const alert = relationships.find((node) => node.props.role === "alert");
    expect(textOf(alert)).toBe("Jira refused the link.");
    // Right under the Blocked by row.
    const siblings = alert.parent!.children;
    const before = siblings[siblings.indexOf(alert) - 1]!;
    expect(
      typeof before !== "string" &&
        before.findAll((node) => isRelationRow(node, "Blocked by")).length,
    ).toBe(1);
    expect(removeButtons(relationRow(view, "Blocked by"))).toEqual([
      "Remove blocker fd-aaaaaa",
      "Remove blocker fd-bbbbbb",
    ]);
    await act(async () => view.unmount());
  });

  it("adds under Blocking by writing the other item's blockers, guarded by its revision", async () => {
    const view = await renderDetail(detailItem({ blocking: [WorkItemId.make("fd-st0013")] }));
    expect(removeButtons(relationRow(view, "Blocking"))).toEqual([
      "Remove fd-st0013 from blocked items",
    ]);
    await openPicker(view);
    await chooseKind(view, "Blocking");
    await type(view, "login");
    readDetail.mockResolvedValueOnce({
      _tag: "Success",
      value: detailItem({
        ref: { sourceId: ref.sourceId, itemId: WorkItemId.make("fd-cccccc") },
        key: "fd-cccccc",
        revision: "r7",
        blockedBy: [WorkItemId.make("fd-zzzzzz")],
      }),
    });
    atomCommand.mockResolvedValueOnce({ _tag: "Success", value: found("fd-cccccc", "Fix login") });
    await act(async () => resultRows(view)[0]!.props.onClick());
    expect(readDetail).toHaveBeenCalledWith({
      environmentId: "env",
      input: { ref: { sourceId: ref.sourceId, itemId: WorkItemId.make("fd-cccccc") } },
    });
    expect(atomCommand).toHaveBeenCalledWith({
      environmentId: "env",
      input: {
        ref: { sourceId: ref.sourceId, itemId: WorkItemId.make("fd-cccccc") },
        blockedBy: [WorkItemId.make("fd-zzzzzz"), ref.itemId],
        expectedRevision: "r7",
      },
    });
    await act(async () => view.unmount());
  });

  it("keeps Blocking read-only and out of the picker where the source cannot write blockers", async () => {
    const view = await renderDetail(
      detailItem({
        blocking: [WorkItemId.make("fd-st0013")],
        capabilities: { ...detailItem().capabilities, fields: ["title", "body", "parent"] },
      }),
    );
    expect(rowLabels(view)).toEqual(["Blocking"]);
    expect(removeButtons(relationRow(view, "Blocking"))).toEqual([]);
    await openPicker(view);
    expect(kinds(view)).toEqual(["Parent"]);
    await act(async () => view.unmount());
  });

  it("renders no comma-separated id field for the item's relations", async () => {
    const view = await renderDetail(
      detailItem({ parent: WorkItemId.make("fd-cccccc"), blockedBy: [blocker, other] }),
    );
    // Open whatever the rows offer to edit, as the owner would.
    for (const edit of buttonsNamed(section(view, "Relationships"), "Edit")) {
      await act(async () => edit.props.onClick());
    }
    const fields = view.root.findAll(
      (node) => node.type === "input" && node.props.placeholder === "Item ids, comma-separated",
    );
    expect(fields).toHaveLength(0);
    await act(async () => view.unmount());
  });
});

it("puts the thread actions in the Threads section, which says None yet. when empty", async () => {
  const view = await renderDetail(detailItem());
  const linked = section(view, "Threads");
  for (const name of ["Start", "Add to prompt", "Link to a thread"]) {
    expect(buttonsNamed(linked, name)).toHaveLength(1);
    expect(buttonsNamed(view.root, name)).toHaveLength(1);
  }
  expect(textOf(linked)).toContain("None yet.");
  await act(async () => view.unmount());
});

it.each([
  ["delivered", "2 threads · Author, Reviewer"],
  ["cancelled", "2 threads · Author, Reviewer"],
] as const)(
  "folds the latest delivery's settled threads, once it was %s, under one line naming them",
  async (outcome, line) => {
    const settledAt = "2026-12-06T10:00:00.000Z";
    const settledLink = (threadId: string) =>
      ({
        ref,
        threadId: ThreadId.make(threadId),
        source: "started",
        origin: "factory",
        linkedAt: "2026-12-06T09:00:00.000Z",
        settledAt,
        snapshot: {
          key: "fd-7k3qa2",
          title: "Ship",
          status: "todo",
          url: null,
          revision: "r1",
          autoStarted: false,
        },
        run: null,
      }) satisfies WorkThreadLink;
    shownItem = detailItem({ links: [settledLink("author"), settledLink("reviewer")] });
    const ended = { outcome, at: settledAt };
    const roles: Record<string, string> = { author: "Author", reviewer: "Reviewer" };
    const threadDeliveries = ({
      children,
    }: {
      readonly children: (deliveryOf: WorkThreadDeliveryOf | null) => ReactNode;
    }) =>
      children((threadId) => ({ deliveryId: "d1", role: roles[threadId]!, latest: true, ended }));
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <WorkItemDetail
          environmentId={EnvironmentId.make("env")}
          projectId={ProjectId.make("project")}
          itemRef={ref}
          threadDeliveries={threadDeliveries}
          onClose={vi.fn()}
        />,
      );
    });
    const linked = section(view, "Threads");
    expect(textOf(linked)).not.toContain("None yet.");
    const folds = linked.findAll((node) => node.props["data-fd-fold"] !== undefined);
    expect(folds).toHaveLength(1);
    const summary = folds[0]!.findAll((node) => node.props["aria-expanded"] !== undefined)[0]!;
    expect(summary.props["aria-expanded"]).toBe(false);
    expect(textOf(summary)).toBe(line);
    expect(
      folds[0]!.findAll((node) => node.type === "button" && textOf(node).startsWith("Author · ")),
    ).toHaveLength(1);
    await act(async () => view.unmount());
  },
);

it("names a delivery's threads by role, state and last run, not their titles", async () => {
  const link = (threadId: string, run: WorkThreadLink["run"]) =>
    ({
      ref,
      threadId: ThreadId.make(threadId),
      source: "started",
      origin: "factory",
      linkedAt: "2026-12-06T09:00:00.000Z",
      snapshot: {
        key: "fd-7k3qa2",
        title: "Ship",
        status: "todo",
        url: null,
        revision: "r1",
        autoStarted: false,
      },
      run,
    }) satisfies WorkThreadLink;
  const shell = (id: string, title: string) => ({
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env"),
    title,
    latestRun: { status: "failed" },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    settledAt: null,
    archivedAt: null,
  });
  threadShells.current = [
    shell("author", "Ship · fd-7k3qa2"),
    shell("reviewer", "Check the docs build"),
  ];
  shownItem = detailItem({
    links: [
      link("author", { status: "failed", at: "2026-12-06T09:30:00.000Z" } as WorkThreadLink["run"]),
      link("reviewer", null),
    ],
  });
  const roles: Record<string, string> = { author: "Author", reviewer: "Reviewer" };
  const threadDeliveries = ({
    children,
  }: {
    readonly children: (deliveryOf: WorkThreadDeliveryOf | null) => ReactNode;
  }) => children((threadId) => ({ deliveryId: "d1", role: roles[threadId]!, latest: true }));
  const threadSignal = () => <span>Blocked</span>;
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkItemDetail
        environmentId={EnvironmentId.make("env")}
        projectId={ProjectId.make("project")}
        itemRef={ref}
        threadDeliveries={threadDeliveries}
        threadSignal={threadSignal}
        onClose={vi.fn()}
      />,
    );
  });
  try {
    const linked = section(view, "Threads");
    const named = linked
      .findAll((node) => node.type === "button" && node.props.onClick)
      .map(textOf)
      .filter((text) => text.startsWith("Author") || text.startsWith("Reviewer"));
    expect(named[0]).toBe("Author · Idle · 4m ago");
    // A delivery's thread reads its role whatever its title.
    expect(named).toContain("Reviewer · Idle");
    expect(textOf(linked)).not.toContain("Ship");
    expect(textOf(linked)).not.toContain("Check the docs build");
    // The delivery's status badge is the Factory heading's, not each thread's.
    expect(textOf(linked)).not.toContain("Blocked");
  } finally {
    threadShells.current = [];
    await act(async () => view.unmount());
  }
});

describe("a delivery's thread rows", () => {
  const link = (threadId: string, settledAt?: string) =>
    ({
      ref,
      threadId: ThreadId.make(threadId),
      source: "started",
      origin: "factory",
      linkedAt: "2026-12-06T09:00:00.000Z",
      ...(settledAt === undefined ? {} : { settledAt }),
      snapshot: {
        key: "fd-7k3qa2",
        title: "Ship",
        status: "todo",
        url: null,
        revision: "r1",
        autoStarted: false,
      },
      run: settledAt === undefined ? null : { status: "completed", at: settledAt },
    }) satisfies WorkThreadLink;
  const shell = (id: string, title: string, settledAt: string | null) => ({
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env"),
    title,
    latestRun: { status: "completed" },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    settledAt,
    archivedAt: null,
  });
  const settledAt = "2026-12-06T10:00:00.000Z";
  const threadDeliveries = ({
    children,
  }: {
    readonly children: (deliveryOf: WorkThreadDeliveryOf | null) => ReactNode;
  }) =>
    children((threadId) =>
      threadId === "reviewer"
        ? { deliveryId: "d1", role: "Reviewer", name: "Review 2", latest: true }
        : { deliveryId: "d1", role: "Author", latest: true },
    );
  const render = async () => {
    threadShells.current = [
      shell("author", "Ship · fd-7k3qa2", null),
      shell("reviewer", "Review: Ship", settledAt),
    ];
    shownItem = detailItem({ links: [link("author"), link("reviewer", settledAt)] });
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <WorkItemDetail
          environmentId={EnvironmentId.make("env")}
          projectId={ProjectId.make("project")}
          itemRef={ref}
          threadDeliveries={threadDeliveries}
          onClose={vi.fn()}
        />,
      );
    });
    return view;
  };
  afterEach(() => {
    threadShells.current = [];
  });
  const rowLines = (root: ReactTestInstance) =>
    root
      .findAll(
        (node) =>
          node.type === "button" &&
          node.props.onClick &&
          node.props["data-menu-item"] === undefined &&
          node.props["data-menu-trigger"] === undefined,
      )
      .map(textOf);

  it("names a review thread titled after the item by its round and state, not the title", async () => {
    const view = await render();
    const lines = rowLines(section(view, "Threads"));
    expect(lines).toContain("Review 2 · Settled · 4m ago");
    expect(lines).toContain("Author · Idle");
    expect(lines.filter((line) => line.includes("Ship"))).toEqual([]);
    expect(textOf(section(view, "Threads"))).not.toContain("Reviewer");
    await act(async () => view.unmount());
  });

  it("puts Unlink in each row's menu, with Open and Copy link, not as a button", async () => {
    const view = await render();
    const threads = section(view, "Threads");
    const menuItems = (name: string) =>
      buttonsNamed(threads, name).filter((node) => node.props["data-menu-item"] !== undefined);
    expect(
      buttonsNamed(threads, "Unlink").filter((node) => node.props["data-menu-item"] === undefined),
    ).toEqual([]);
    for (const name of ["Open", "Copy link", "Unlink"]) expect(menuItems(name)).toHaveLength(2);
    const triggers = threads.findAll(
      (node) =>
        node.type === "button" &&
        node.props["data-menu-trigger"] &&
        typeof node.props["aria-label"] === "string" &&
        node.props["aria-label"].startsWith("Actions for "),
    );
    expect(triggers.map((node) => node.props["aria-label"])).toEqual([
      "Actions for Ship · fd-7k3qa2",
      "Actions for Review: Ship",
    ]);
    await act(async () => view.unmount());
  });

  it("opens a row's menu at the pointer on right-click", async () => {
    const view = await render();
    const [card] = section(view, "Threads").findAll(
      (node) => typeof node.type === "string" && typeof node.props.onContextMenu === "function",
    );
    const rowMenus = () =>
      card!.findAll((node) => typeof node.props.onOpenChange === "function" && node.props.open);
    expect(rowMenus()).toHaveLength(0);
    const preventDefault = vi.fn();
    await act(async () => card!.props.onContextMenu({ preventDefault, clientX: 10, clientY: 20 }));
    expect(preventDefault).toHaveBeenCalled();
    expect(rowMenus()).toHaveLength(1);
    // Anchored at the pointer, not under the "⋯" button.
    expect(card!.findAll((node) => node.props.anchor !== undefined)).toHaveLength(1);
    await act(async () => view.unmount());
  });

  it("leads with Continue on an open thread and keeps Start in the menu", async () => {
    const view = await render();
    const threads = section(view, "Threads");
    const top = (name: string) =>
      buttonsNamed(threads, name).filter((node) => node.props["data-menu-item"] === undefined);
    expect(top("Continue")).toHaveLength(1);
    for (const name of ["Start", "Add to prompt", "Link to a thread"]) {
      expect(top(name)).toEqual([]);
      expect(buttonsNamed(threads, name)).toHaveLength(1);
    }
    await act(async () => view.unmount());
  });
});

it("shows the item's labels in the status row, beside the label picker and no text field", async () => {
  const view = await renderDetail(detailItem({ labels: ["ui", "fd"] }));
  const status = view.root.find(
    (node) => node.props.role === "group" && node.props["aria-label"] === "Work status",
  );
  expect(textOf(status)).toContain("ui");
  expect(textOf(status)).toContain("fd");
  expect(view.root.findAll((node) => node.props["aria-label"] === "Labels")).toHaveLength(0);
  expect(status.findAll((node) => node.type === "input")).toHaveLength(0);
  const picker = status.find((node) => node.props["data-label-picker"] === true);
  expect(picker.props["data-applied"]).toBe("ui,fd");
  await act(async () => view.unmount());
});

it("sends a label picked from the source's suggestions to the label change", async () => {
  atomCommand.mockReset();
  atomCommand.mockResolvedValue({ _tag: "Failure", cause: Cause.fail("stop") });
  const view = await renderDetail(
    detailItem({ labels: ["ui"] }),
    undefined,
    new Map([
      ["android", 2],
      ["loop-check", 4],
    ]),
  );
  const suggested = view.root.findAll((node) => node.props["data-suggested-label"] === true);
  expect(suggested.map(textOf)).toEqual(["android", "loop-check"]);
  await act(async () => suggested[0]!.props.onClick());
  expect(atomCommand).toHaveBeenCalledTimes(1);
  expect(atomCommand.mock.calls[0]![0]).toMatchObject({
    input: { ref, labels: { add: ["android"], remove: [] } },
  });
  await act(async () => view.unmount());
});

it("marks a priority the source cannot change beside its name in the status row", async () => {
  const view = await renderDetail(detailItem({ priority: "high" }));
  const status = view.root.find(
    (node) => node.props.role === "group" && node.props["aria-label"] === "Work status",
  );
  expect(priorityMarks(status)).toEqual(["high"]);
  await act(async () => view.unmount());
});

it("keeps the comment box one line and its button hidden until there is text", async () => {
  const view = await renderDetail(detailItem());
  const comments = section(view, "Comments");
  const box = () => comments.find((node) => node.type === "textarea");
  expect(box().props.rows).toBe(1);
  expect(buttonsNamed(comments, "Comment")).toHaveLength(0);
  expect(textOf(comments)).not.toContain("No comments yet.");
  await act(async () => box().props.onChange({ target: { value: "Looks good" } }));
  expect(box().props.rows).toBeUndefined();
  expect(buttonsNamed(comments, "Comment")).toHaveLength(1);
  await act(async () => view.unmount());
});

it("refreshes from an icon button in the header", async () => {
  const view = await renderDetail(detailItem());
  expect(
    view.root.findAll(
      (node) => node.type === "button" && node.props["aria-label"] === "Refresh item",
    ),
  ).toHaveLength(1);
  expect(buttonsNamed(view.root, "Refresh")).toHaveLength(0);
  await act(async () => view.unmount());
});

describe("an item whose read failed", () => {
  afterEach(() => {
    readFailure.error = null;
    readFailure.pending = false;
    readFailure.refresh.mockReset();
  });

  const renderFailed = async () => {
    shownItem = null;
    readFailure.error = "The source could not be reached.";
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(detail());
    });
    return view;
  };

  const fdStates = (view: ReactTestRenderer, state: string) =>
    view.root.findAll(
      (node) => typeof node.type === "string" && node.props["data-fd-state"] === state,
    );

  it("shows the shared failure with Retry, which reads the item again", async () => {
    const view = await renderFailed();
    const [failure] = fdStates(view, "failure");
    expect(failure).toBeDefined();
    expect(textOf(failure!)).toContain("The source could not be reached.");
    expect(view.root.findAll((node) => node.props["data-spinner"] !== undefined)).toHaveLength(0);
    const [retry] = buttonsNamed(failure!, "Retry");
    expect(retry).toBeDefined();
    await act(async () => retry!.props.onClick());
    expect(readFailure.refresh).toHaveBeenCalledTimes(1);
    await act(async () => view.unmount());
  });

  it("shows the section skeleton, not a spinner, the error or Retry, while it reads again", async () => {
    readFailure.pending = true;
    const view = await renderFailed();
    expect(fdStates(view, "section-loading")).toHaveLength(1);
    expect(view.root.findAll((node) => node.props["data-spinner"] !== undefined)).toHaveLength(0);
    expect(buttonsNamed(view.root, "Retry")).toHaveLength(0);
    expect(textOf(view.root)).not.toContain("The source could not be reached.");
    await act(async () => view.unmount());
  });
});

describe("a finished item's threads", () => {
  const endedAt = "2026-12-06T10:00:00.000Z";
  const settledLink = (threadId: string) =>
    ({
      ref,
      threadId: ThreadId.make(threadId),
      source: "started",
      origin: "factory",
      linkedAt: "2026-12-06T09:00:00.000Z",
      settledAt: endedAt,
      snapshot: {
        key: "fd-7k3qa2",
        title: "Ship",
        status: "todo",
        url: null,
        revision: "r1",
        autoStarted: false,
      },
      run: null,
    }) satisfies WorkThreadLink;
  const roles: Record<string, string> = { author: "Author", reviewer: "Reviewer" };
  const threadDeliveries = ({
    children,
  }: {
    readonly children: (deliveryOf: WorkThreadDeliveryOf | null) => ReactNode;
  }) =>
    children((threadId) => ({
      deliveryId: "d1",
      role: roles[threadId]!,
      latest: true,
      ended: { outcome: "delivered", at: endedAt },
    }));
  // Factory's section, which says how the delivery ended and when.
  const factorySection: WorkItemSection = () => (
    <section aria-label="Factory">
      Done · PR #417 merged <time dateTime={endedAt}>4m ago</time>
    </section>
  );
  const render = async (status: WorkItemDetailValue["status"]) => {
    shownItem = detailItem({ status, links: [settledLink("author"), settledLink("reviewer")] });
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <WorkItemDetail
          environmentId={EnvironmentId.make("env")}
          projectId={ProjectId.make("project")}
          itemRef={ref}
          itemSection={factorySection}
          threadDeliveries={threadDeliveries}
          onClose={vi.fn()}
        />,
      );
    });
    return view;
  };
  const topLevel = (root: ReactTestInstance, name: string) =>
    buttonsNamed(root, name).filter((node) => node.props["data-menu-item"] === undefined);
  const menuItems = (root: ReactTestInstance, name: string) =>
    buttonsNamed(root, name).filter((node) => node.props["data-menu-item"] !== undefined);

  it.each(["done", "cancelled"] as const)(
    "says once when a %s item's delivery ended and puts the thread actions in one menu",
    async (status) => {
      const view = await render(status);
      expect(view.root.findAll((node) => node.type === "time")).toHaveLength(1);
      expect(textOf(view.root).split("4m ago")).toHaveLength(2);
      const threads = section(view, "Threads");
      for (const name of ["Start", "Add to prompt", "Link to a thread"]) {
        expect(topLevel(view.root, name)).toHaveLength(0);
        expect(menuItems(threads, name)).toHaveLength(1);
      }
      expect(
        threads.findAll(
          (node) =>
            node.type === "button" &&
            node.props["data-menu-trigger"] &&
            node.props["aria-label"] === "Thread actions",
        ),
      ).toHaveLength(1);
      await act(async () => view.unmount());
    },
  );

  it("leads an open item's thread actions with Start and folds the rest into one menu", async () => {
    const view = await render("in_progress");
    const threads = section(view, "Threads");
    expect(topLevel(threads, "Start")).toHaveLength(1);
    expect(menuItems(threads, "Start")).toHaveLength(0);
    for (const name of ["Add to prompt", "Link to a thread"]) {
      expect(topLevel(threads, name)).toHaveLength(0);
      expect(menuItems(threads, name)).toHaveLength(1);
    }
    await act(async () => view.unmount());
  });
});

const THREAD_ACTIONS = ["Continue", "Start", "Add to prompt", "Link to a thread"];
// A feature's section that answers whether it holds the item, and which threads it launched.
const sectionHolding = (answer: () => WorkItemHold): WorkItemSection =>
  Object.assign(() => null, {
    Hold: ({ children }: { readonly children: (hold: WorkItemHold | null) => ReactNode }) =>
      children(answer()),
  });

it("offers no thread actions, and no Unlink on the holding feature's threads, while it holds the item", async () => {
  const launched = ThreadId.make("thread-launched");
  const own = ThreadId.make("thread-own");
  let held = true;
  const Section = sectionHolding(() => ({
    held,
    offersStart: false,
    launched: (threadId) => threadId === launched,
  }));
  const link = (threadId: ThreadId): WorkThreadLink => ({
    ref,
    threadId,
    source: "started",
    linkedAt: "2026-12-06T04:20:00.000Z",
    snapshot: {
      key: "fd-7k3qa2",
      title: "Ship",
      status: "todo",
      url: null,
      revision: "r1",
      autoStarted: false,
    },
    run: null,
  });
  const view = await renderDetail(detailItem({ links: [link(launched), link(own)] }), Section);
  const threads = () => section(view, "Threads");
  for (const name of THREAD_ACTIONS) expect(buttonsNamed(threads(), name)).toHaveLength(0);
  // Each row still opens its thread; only the owner's own thread keeps its Unlink.
  expect(buttonsNamed(threads(), "thread-launched")).toHaveLength(1);
  expect(buttonsNamed(threads(), "Unlink")).toHaveLength(1);

  held = false;
  await act(async () => view.update(detail(Section)));
  for (const name of ["Start", "Add to prompt", "Link to a thread"]) {
    expect(buttonsNamed(threads(), name)).toHaveLength(1);
  }
  expect(buttonsNamed(threads(), "Unlink")).toHaveLength(2);
  await act(async () => view.unmount());
});

it("keeps Start outline where the feature's card offers its own start", async () => {
  const Section = sectionHolding(() => ({ held: false, offersStart: true, launched: () => false }));
  const view = await renderDetail(detailItem(), Section);
  expect(buttonsNamed(section(view, "Threads"), "Start")[0]!.props.variant).toBe("outline");
  await act(async () => view.unmount());
  const alone = await renderDetail(detailItem());
  expect(buttonsNamed(section(alone, "Threads"), "Start")[0]!.props.variant).toBe("default");
  await act(async () => alone.unmount());
});

it("says why a merged item waiting on Mark done could not be marked done on merge", async () => {
  const view = await renderDetail(
    detailItem({
      status: "in_progress",
      held: {
        ended: "delivery",
        outcome: "finished",
        at: "2026-12-10T10:00:00.000Z",
        pullRequestNumber: 42,
        markDoneFailed: "The task file could not be written.",
      },
    }),
  );
  expect(buttonsNamed(view.root, "Mark done")).toHaveLength(1);
  expect(textOf(view.root)).toContain(
    "Merged, but could not be marked done: The task file could not be written.",
  );
  await act(async () => view.unmount());
});

describe("the waiting line's Move back", () => {
  const failed = {
    status: "in_progress" as const,
    held: {
      ended: "delivery" as const,
      outcome: "failed" as const,
      at: "2026-12-10T10:00:00.000Z",
    },
  };
  const toTodo = (id: string, toName: string) => ({
    id,
    name: toName,
    to: "todo" as const,
    toName,
    requiresFields: false,
  });
  const jira = (transitions: ReadonlyArray<ReturnType<typeof toTodo>>) =>
    detailItem({
      ...failed,
      kind: "jira",
      nativeStatus: { id: "3", name: "In Progress" },
      transitions: [...transitions, { ...toTodo("51", "Done"), to: "done" }],
      capabilities: { ...detailItem().capabilities, transitions: true, statuses: ["todo", "done"] },
    });
  const statusRow = (view: ReactTestRenderer) =>
    view.root.find(
      (node) => node.props.role === "group" && node.props["aria-label"] === "Work status",
    );
  const waitingLine = (view: ReactTestRenderer) =>
    view.root.find((node) => node.type === "div" && node.props.role === "status");

  it("renders below the status row, so the status button does not move when it appears", async () => {
    const view = await renderDetail(detailItem(failed));
    const order = view.root.findAll(
      (node) => node === statusRow(view) || node === waitingLine(view),
    );
    expect(order.map((node) => node.props.role)).toEqual(["group", "status"]);
    expect(buttonsNamed(waitingLine(view), "Move back to To do")).toHaveLength(1);
    await act(async () => view.unmount());
  });

  it("names the source's own to-do status and moves through its transition", async () => {
    atomCommand.mockReset();
    atomCommand.mockResolvedValue({ _tag: "Failure", cause: Cause.fail("stop") });
    const view = await renderDetail(jira([toTodo("41", "Backlog")]));
    expect(buttonsNamed(waitingLine(view), "Move back to To do")).toHaveLength(0);
    const [button] = buttonsNamed(waitingLine(view), "Move back to Backlog");
    expect(button).toBeDefined();
    await act(async () => button!.props.onClick());
    expect(atomCommand.mock.calls[0]![0]).toMatchObject({ input: { ref, transitionId: "41" } });
    expect(atomCommand.mock.calls[0]![0].input).not.toHaveProperty("status");
    await act(async () => view.unmount());
  });

  it("is absent when the source offers no to-do status to move to", async () => {
    const view = await renderDetail(jira([]));
    expect(textOf(waitingLine(view))).not.toContain("Move back");
    await act(async () => view.unmount());
  });
});

const trackedTime = {
  originalEstimate: "1d",
  originalEstimateSeconds: 28_800,
  timeSpent: "3h",
  timeSpentSeconds: 10_800,
  remaining: "5h",
  remainingSeconds: 18_000,
  logs: [
    {
      id: "101",
      author: { id: "me-1", label: "Me" },
      timeSpent: "2h",
      seconds: 7200,
      startedAt: "2026-12-09T09:00:00.000Z",
      note: "Pairing",
      mine: true,
    },
    {
      id: "100",
      author: { id: "acc-1", label: "Ann" },
      timeSpent: "1h",
      seconds: 3600,
      startedAt: "2026-12-08T09:00:00.000Z",
      note: "",
      mine: false,
    },
  ],
  logsTruncated: false,
};
const timeSections = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.type === "section" && node.props["aria-label"] === "Time");
/** Time keeps its work logs closed until asked. */
const openWorkLogs = (view: ReactTestRenderer) =>
  act(async () =>
    view.root
      .find((node) => node.type === "button" && textOf(node).startsWith("Show work logs"))
      .props.onClick(),
  );

it("shows a Time section for a Jira item that tracks time and none for a Markdown item", async () => {
  const jira = await renderDetail(detailItem({ kind: "jira", time: trackedTime }));
  await openWorkLogs(jira);
  const time = section(jira, "Time");
  expect(textOf(time)).toContain("3h logged of 8h, 5h left");
  expect(time.findAll((node) => node.props.role === "meter")[0]!.props["aria-valuenow"]).toBe(38);
  expect(textOf(time)).toContain("Pairing");
  // Only the log the signed-in account wrote can be edited or deleted.
  for (const action of ["Edit", "Delete"]) {
    expect(
      time
        .findAll((node) => node.type === "button" && node.props["aria-label"]?.startsWith(action))
        .map((node) => node.props["aria-label"]),
    ).toEqual([`${action} 2h work log`]);
  }
  await act(async () => jira.unmount());

  const markdown = await renderDetail(detailItem());
  expect(timeSections(markdown)).toHaveLength(0);
  await act(async () => markdown.unmount());
});

it("refuses a duration in another form in the estimate's words, sending nothing", async () => {
  atomCommand.mockClear();
  const view = await renderDetail(detailItem({ kind: "jira", time: trackedTime }));
  const time = () => section(view, "Time");
  await act(async () => buttonsNamed(time(), "Log time")[0]!.props.onClick());
  const spent = () =>
    time().find((node) => node.type === "input" && node.props["aria-label"] === "Time spent");
  await act(async () => spent().props.onChange({ target: { value: "90 minutes" } }));
  await act(async () => buttonsNamed(time(), "Log")[0]!.props.onClick());
  expect(textOf(time().find((node) => node.props.role === "alert"))).toBe(
    'The duration "90 minutes" is not a Jira duration such as 4h, 1d 4h or 30m: weeks, days, hours and minutes, largest first.',
  );
  expect(atomCommand).not.toHaveBeenCalled();
  await act(async () => view.unmount());
});

it("logs time and offers an Undo that deletes that log", async () => {
  atomCommand.mockReset();
  atomCommand.mockResolvedValue({ _tag: "Success", value: { logId: "300" } });
  const view = await renderDetail(detailItem({ kind: "jira", time: trackedTime }));
  const time = () => section(view, "Time");
  await act(async () => buttonsNamed(time(), "Log time")[0]!.props.onClick());
  const field = (label: string) =>
    time().find((node) => node.props["aria-label"] === label && node.props.onChange);
  await act(async () => field("Time spent").props.onChange({ target: { value: "30m" } }));
  await act(async () => field("Work log note").props.onChange({ target: { value: "Review" } }));
  await act(async () => buttonsNamed(time(), "Log")[0]!.props.onClick());
  const logged = atomCommand.mock.calls[0]![0] as {
    readonly input: { readonly duration: string; readonly note: string; readonly ref: unknown };
  };
  expect(logged.input).toMatchObject({ ref, duration: "30m", note: "Review" });
  const toast = toastsAdded.mock.calls.at(-1)![0] as {
    readonly title: string;
    readonly undo: { readonly run: () => Promise<boolean> };
  };
  expect(toast.title).toBe("30m logged on fd-7k3qa2");
  await act(async () => {
    await toast.undo.run();
  });
  expect(atomCommand.mock.calls.at(-1)![0]).toMatchObject({
    input: { ref, logId: "300", restoreRemaining: "5h" },
  });
  await act(async () => view.unmount());
});

it("logs a quick amount for today in one click, with the form's Undo toast", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 10, 15, 30));
  atomCommand.mockReset();
  atomCommand.mockResolvedValue({ _tag: "Success", value: { logId: "301" } });
  toastsAdded.mockReset();
  const view = await renderDetail(detailItem({ kind: "jira", time: trackedTime }));
  const time = () => section(view, "Time");
  const quick = time().find(
    (node) => node.type === "button" && node.props["aria-label"] === "Log 30m for today",
  );
  await act(async () => quick.props.onClick());
  expect(atomCommand).toHaveBeenCalledTimes(1);
  expect(atomCommand.mock.calls[0]![0]).toMatchObject({
    input: {
      ref,
      duration: "30m",
      startedAt: workTimeStartedAt(
        workLocalDay(new Date(2026, 11, 10)),
        new Date(2026, 11, 10, 15, 30),
      ),
    },
  });
  expect(atomCommand.mock.calls[0]![0].input).not.toHaveProperty("note");
  const toast = toastsAdded.mock.calls.at(-1)![0] as {
    readonly title: string;
    readonly undo: { readonly run: () => Promise<boolean> };
  };
  expect(toast.title).toBe("30m logged on fd-7k3qa2");
  await act(async () => {
    await toast.undo.run();
  });
  expect(atomCommand.mock.calls.at(-1)![0]).toMatchObject({
    input: { ref, logId: "301", restoreRemaining: "5h" },
  });
  // The form stays closed: a quick amount asks for nothing more.
  expect(
    time().findAll((node) => node.type === "input" && node.props["aria-label"] === "Time spent"),
  ).toHaveLength(0);
  vi.useRealTimers();
  await act(async () => view.unmount());
});

it("reads every figure in Time the same way: minutes under an hour, then hours and minutes", async () => {
  const view = await renderDetail(
    detailItem({
      kind: "jira",
      time: {
        ...trackedTime,
        timeSpent: "0.25h",
        timeSpentSeconds: 900,
        originalEstimate: "1.5h",
        originalEstimateSeconds: 5_400,
        remaining: "0.75h",
        remainingSeconds: 2_700,
        logs: [{ ...trackedTime.logs[0]!, timeSpent: "0.25h", seconds: 900 }],
      },
    }),
  );
  await openWorkLogs(view);
  const text = textOf(section(view, "Time"));
  expect(text).toContain("15m logged of 1h 30m, 45m left");
  expect(text).not.toContain("0.25h");
  expect(
    view.root.findAll(
      (node) => node.type === "button" && node.props["aria-label"] === "Delete 15m work log",
    ),
  ).toHaveLength(1);
  await act(async () => view.unmount());
});

const untrackedTime = {
  originalEstimate: null,
  originalEstimateSeconds: null,
  timeSpent: null,
  timeSpentSeconds: null,
  remaining: null,
  remainingSeconds: null,
  logs: [],
  logsTruncated: false,
};

it("undoes a log on an item with no estimate leaving it none, and says no time is left", async () => {
  atomCommand.mockReset();
  atomCommand.mockResolvedValue({ _tag: "Success", value: { logId: "300" } });
  const view = await renderDetail(detailItem({ kind: "jira", time: untrackedTime }));
  const time = () => section(view, "Time");
  await act(async () => buttonsNamed(time(), "Log time")[0]!.props.onClick());
  await act(async () =>
    time()
      .find((node) => node.props["aria-label"] === "Time spent" && node.props.onChange)
      .props.onChange({ target: { value: "15m" } }),
  );
  await act(async () => buttonsNamed(time(), "Log")[0]!.props.onClick());
  const toast = toastsAdded.mock.calls.at(-1)![0] as {
    readonly undo: { readonly run: () => Promise<boolean> };
  };
  await act(async () => {
    await toast.undo.run();
  });
  expect(atomCommand.mock.calls.at(-1)![0]).toMatchObject({
    input: { ref, logId: "300", restoreRemaining: null },
  });
  expect(textOf(time())).toContain("0m logged");
  expect(textOf(time())).not.toContain("left");
  expect(textOf(time())).toContain("Add estimate");
  await act(async () => view.unmount());
});

it("deletes a log of the account's own only after a confirmation naming its duration", async () => {
  atomCommand.mockReset();
  atomCommand.mockResolvedValue({ _tag: "Success", value: undefined });
  const view = await renderDetail(detailItem({ kind: "jira", time: trackedTime }));
  await openWorkLogs(view);
  const remove = view.root.find(
    (node) => node.type === "button" && node.props["aria-label"] === "Delete 2h work log",
  );
  await act(async () => remove.props.onClick());
  expect(atomCommand).not.toHaveBeenCalled();
  const dialog = view.root.find((node) => node.props.role === "alertdialog");
  expect(textOf(dialog)).toContain("Delete the 2h work log?");
  await act(async () => buttonsNamed(dialog, "Delete work log")[0]!.props.onClick());
  const deleted = atomCommand.mock.calls[0]![0] as { readonly input: object };
  expect(deleted.input).toMatchObject({ ref, logId: "101" });
  // A deliberate delete gives the log's time back to the remaining estimate.
  expect(deleted.input).not.toHaveProperty("restoreRemaining");
  await act(async () => view.unmount());
});

it("edits a log of the account's own in place and offers an Undo that puts it back", async () => {
  atomCommand.mockReset();
  atomCommand.mockResolvedValue({ _tag: "Success", value: untrackedTime });
  toastsAdded.mockReset();
  const view = await renderDetail(detailItem({ kind: "jira", time: trackedTime }));
  await openWorkLogs(view);
  const time = () => section(view, "Time");
  const field = (label: string) =>
    time().find((node) => node.props["aria-label"] === label && node.props.onChange);
  await act(async () =>
    time()
      .find((node) => node.type === "button" && node.props["aria-label"] === "Edit 2h work log")
      .props.onClick(),
  );
  expect(field("Time spent").props.value).toBe("2h");
  expect(field("Day worked").props.value).toBe(workLocalDay(new Date("2026-12-09T09:00:00.000Z")));
  expect(field("Work log note").props.value).toBe("Pairing");
  await act(async () => field("Time spent").props.onChange({ target: { value: "2h 15m" } }));
  await act(async () =>
    field("Work log note").props.onChange({ target: { value: "Pairing on login" } }),
  );
  await act(async () => buttonsNamed(time(), "Save")[0]!.props.onClick());
  expect(atomCommand).toHaveBeenCalledTimes(1);
  expect(atomCommand.mock.calls[0]![0]).toMatchObject({
    input: {
      ref,
      logId: "101",
      duration: "2h 15m",
      startedAt: "2026-12-09T09:00:00.000Z",
      note: "Pairing on login",
    },
  });
  // Saved, the row reads as a log again.
  expect(time().findAll((node) => node.props["aria-label"] === "Time spent")).toHaveLength(0);
  const toast = toastsAdded.mock.calls.at(-1)![0] as {
    readonly title: string;
    readonly undo: { readonly run: () => Promise<boolean> };
  };
  expect(toast.title).toBe("Work log changed to 2h 15m on fd-7k3qa2");
  await act(async () => {
    await toast.undo.run();
  });
  expect(atomCommand.mock.calls.at(-1)![0]).toMatchObject({
    input: {
      ref,
      logId: "101",
      duration: "2h",
      startedAt: "2026-12-09T09:00:00.000Z",
      note: "Pairing",
    },
  });
  await act(async () => view.unmount());
});

it("moves an edited log to a new day at its own time of day, and Cancel sends nothing", async () => {
  atomCommand.mockReset();
  atomCommand.mockResolvedValue({ _tag: "Success", value: untrackedTime });
  const view = await renderDetail(detailItem({ kind: "jira", time: trackedTime }));
  await openWorkLogs(view);
  const time = () => section(view, "Time");
  const field = (label: string) =>
    time().find((node) => node.props["aria-label"] === label && node.props.onChange);
  const edit = () =>
    time()
      .find((node) => node.type === "button" && node.props["aria-label"] === "Edit 2h work log")
      .props.onClick();
  await act(async () => edit());
  await act(async () => field("Time spent").props.onChange({ target: { value: "3h" } }));
  await act(async () => buttonsNamed(time(), "Cancel").at(-1)!.props.onClick());
  expect(atomCommand).not.toHaveBeenCalled();
  expect(textOf(time())).toContain("2h");

  await act(async () => edit());
  await act(async () => field("Day worked").props.onChange({ target: { value: "2026-12-07" } }));
  await act(async () => buttonsNamed(time(), "Save")[0]!.props.onClick());
  expect(atomCommand.mock.calls[0]![0]).toMatchObject({
    input: {
      logId: "101",
      duration: "2h",
      startedAt: workTimeStartedAt("2026-12-07", new Date("2026-12-09T09:00:00.000Z")),
    },
  });
  await act(async () => view.unmount());
});

it("shows a Fix versions row for a Jira item and none for a GitHub item", async () => {
  const fixVersions = (view: ReactTestRenderer) =>
    view.root
      .findAll((node) => node.type === "div" && node.props["data-fix-versions"] !== undefined)
      .map((node) => node.props["data-fix-versions"]);
  const capabilities = detailItem().capabilities;
  const jira = await renderDetail(
    detailItem({
      kind: "jira",
      fixVersions: ["1.4"],
      capabilities: { ...capabilities, fields: [...capabilities.fields, "fixVersions"] },
    }),
  );
  expect(fixVersions(jira)).toEqual(["writable"]);
  await act(async () => jira.unmount());
  const github = await renderDetail(detailItem({ kind: "github" }));
  expect(fixVersions(github)).toEqual([]);
  await act(async () => github.unmount());
});

/** A Jira source's workflow, read for the item's status menu while the block's tests run. */
const withJiraWorkflow = () => {
  beforeEach(() => {
    workflow.statuses = JIRA_WORKFLOW;
  });
  afterEach(() => {
    workflow.statuses = null;
  });
};
const JIRA_WORKFLOW = [
  { id: "2", name: "Backlog", status: "todo" },
  { id: "3", name: "Refinement", status: "in_progress" },
  { id: "4", name: "In Progress", status: "in_progress" },
  { id: "5", name: "Done", status: "done" },
];

describe("Undo of a status change on a Jira item", () => {
  withJiraWorkflow();
  const toTodo = (id: string, toName: string) => ({
    id,
    name: toName,
    to: "todo" as const,
    toName,
    requiresFields: false,
  });
  const backlog = detailItem({
    kind: "jira",
    nativeStatus: { id: "2", name: "Backlog" },
    transitions: [{ ...toTodo("31", "Refinement"), to: "in_progress" }],
    capabilities: { ...detailItem().capabilities, transitions: true, statuses: [] },
  });
  const movedToRefinement = async () => {
    atomCommand.mockReset();
    toastsAdded.mockReset();
    atomCommand.mockResolvedValue({
      _tag: "Success",
      value: {
        ...backlog,
        status: "in_progress",
        nativeStatus: { id: "3", name: "Refinement" },
        revision: "r2",
      },
    });
    const view = await renderDetail(backlog);
    const status = view.root.find(
      (node) => node.props.role === "group" && node.props["aria-label"] === "Work status",
    );
    await act(async () => buttonsNamed(status, "Refinement")[0]!.props.onClick());
    const toast = toastsAdded.mock.calls.at(-1)![0] as {
      readonly undo: { readonly undone: string; readonly run: () => Promise<boolean> };
    };
    atomCommand.mockClear();
    return { view, undo: toast.undo };
  };
  const transitionsBack = (transitions: ReadonlyArray<ReturnType<typeof toTodo>>) =>
    readDetail.mockResolvedValue({ _tag: "Success", value: { ...backlog, transitions } });

  it("goes straight back through the transition to the status it left", async () => {
    const { view, undo } = await movedToRefinement();
    transitionsBack([
      toTodo("41", "On Hold"),
      toTodo("42", "Backlog"),
      toTodo("43", "Ready for QA"),
    ]);
    expect(undo.undone).toBe("Undone. fd-7k3qa2 is back in Backlog");
    let applied: boolean | undefined;
    await act(async () => {
      applied = await undo.run();
    });
    expect(applied).toBe(true);
    expect(atomCommand).toHaveBeenCalledTimes(1);
    expect(atomCommand.mock.calls[0]![0]).toMatchObject({
      input: { ref, transitionId: "42", expectedRevision: "r2", restoreRelease: "uuid" },
    });
    expect(atomCommand.mock.calls[0]![0].input).not.toHaveProperty("status");
    expect(textOf(view.root)).not.toContain("Several transitions reach");
    await act(async () => view.unmount());
  });

  it("names the status in the chooser when several transitions reach it", async () => {
    const { view, undo } = await movedToRefinement();
    transitionsBack([toTodo("41", "On Hold"), toTodo("42", "Backlog"), toTodo("44", "Backlog")]);
    await act(async () => {
      await undo.run();
    });
    expect(atomCommand).not.toHaveBeenCalled();
    expect(textOf(view.root)).toContain("Several transitions reach Backlog:");
    await act(async () => buttonsNamed(view.root, "Backlog").at(-1)!.props.onClick());
    expect(atomCommand.mock.calls[0]![0]).toMatchObject({
      input: { ref, transitionId: "44", expectedRevision: "r2", restoreRelease: "uuid" },
    });
    await act(async () => view.unmount());
  });
});

describe("the status button while a picked status is written", () => {
  withJiraWorkflow();
  const backlog = detailItem({
    kind: "jira",
    nativeStatus: { id: "2", name: "Backlog" },
    transitions: [
      { id: "31", name: "Start", to: "in_progress", toName: "In Progress", requiresFields: false },
    ],
    capabilities: { ...detailItem().capabilities, transitions: true, statuses: [] },
  });
  const pickInProgress = async () => {
    let finish!: (result: unknown) => void;
    atomCommand.mockReset();
    toastsAdded.mockReset();
    atomCommand.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const view = await renderDetail(backlog);
    const trigger = () =>
      view.root.find(
        (node) =>
          node.type === "button" &&
          node.props["data-menu-trigger"] === true &&
          node.props["aria-label"] !== "Thread actions",
      );
    const spinners = () =>
      trigger().findAll((node) => node.type === "span" && node.props["data-spinner"] === true);
    await act(async () => {
      void buttonsNamed(view.root, "In Progress")[0]!.props.onClick();
    });
    expect(textOf(trigger())).toBe("In Progress");
    expect(spinners()).toHaveLength(1);
    expect(trigger().props.disabled).toBe(true);
    expect(trigger().props["aria-busy"]).toBe(true);
    return {
      view,
      trigger,
      spinners,
      finish: (result: unknown) => act(async () => finish(result)),
    };
  };

  it("shows the picked status with a spinner, disabled, until the write returns", async () => {
    const { view, trigger, spinners, finish } = await pickInProgress();
    await finish({
      _tag: "Success",
      value: { ...backlog, status: "in_progress", revision: "r2" },
    });
    expect(spinners()).toHaveLength(0);
    expect(trigger().props.disabled).toBe(false);
    expect(trigger().props["aria-busy"]).toBe(false);
    expect(toastsAdded).toHaveBeenCalledTimes(1);
    await act(async () => view.unmount());
  });

  it("shows the previous status again when the write fails", async () => {
    const { view, trigger, spinners, finish } = await pickInProgress();
    await finish({
      _tag: "Failure",
      cause: Cause.fail({ _tag: "WorkUnavailable", detail: "Jira is down." }),
    });
    expect(textOf(trigger())).toBe("Backlog");
    expect(spinners()).toHaveLength(0);
    expect(trigger().props.disabled).toBe(false);
    expect(toastsAdded).not.toHaveBeenCalled();
    await act(async () => view.unmount());
  });
});

describe("the status menu", () => {
  const jiraWorkflow = [
    { id: "1", name: "To Do", status: "todo" },
    { id: "2", name: "Backlog", status: "todo" },
    { id: "3", name: "Refinement", status: "in_progress" },
    { id: "4", name: "In Review", status: "in_progress" },
    { id: "5", name: "Done", status: "done" },
  ] as const;
  const transition = (id: string, toName: string, to: "todo" | "in_progress" | "done") => ({
    id,
    name: `Move ${id}`,
    to,
    toName,
    requiresFields: false,
  });
  const jiraItem = detailItem({
    kind: "jira",
    nativeStatus: { id: "1", name: "To Do" },
    transitions: [
      transition("31", "In Review", "in_progress"),
      transition("21", "Backlog", "todo"),
    ],
    capabilities: { ...detailItem().capabilities, transitions: true, statuses: [] },
  });
  beforeEach(() => {
    workflow.statuses = jiraWorkflow;
    readDetail.mockResolvedValue({ _tag: "Success", value: jiraItem });
  });
  afterEach(() => {
    workflow.statuses = null;
    readDetail.mockReset();
    atomCommand.mockReset();
  });

  /** A menu's group labels and rows in order, each row with its marks. */
  const menuOf = (root: ReactTestInstance) =>
    root
      .findAll(
        (node) =>
          (node.type === "span" && node.props["data-group-label"] === true) ||
          (node.type === "button" && node.props["data-menu-item"] === true),
      )
      .map((node) =>
        node.type === "span"
          ? `group: ${textOf(node)}`
          : [
              node.findAll((part) => part.props["data-unreachable"] === true).length > 0
                ? `${textOf(node).replace("Not reachable from here", "")} (not reachable)`
                : textOf(node),
              node.props["data-current"] === true ? "(current)" : "",
            ]
              .filter(Boolean)
              .join(" "),
      );
  const panelMenu = (view: ReactTestRenderer) =>
    menuOf(
      view.root.find(
        (node) => node.props.role === "group" && node.props["aria-label"] === "Work status",
      ),
    );
  const cardMenu = async (
    item: WorkItemDetailValue = jiraItem,
    statuses: ReadonlyArray<WorkWorkflowStatus> = jiraWorkflow,
    read: (card: ReactTestInstance, board: ReactTestInstance) => unknown = menuOf,
  ) => {
    const source = {
      sourceId: ref.sourceId,
      kind: item.kind,
      label: item.kind,
      capabilities: item.capabilities,
    } as unknown as WorkSource;
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <WorkBoard
          environmentId={EnvironmentId.make("env")}
          columns={workBoardColumns([{ sourceId: ref.sourceId, statuses }])}
          entries={[{ source, item }]}
          canMove
          openColumns={new Set()}
          onToggleColumn={vi.fn()}
          counts={{ openMore: false, closedLoaded: true, closedMore: false }}
          isSelected={() => false}
          onSelect={vi.fn()}
          metaOf={(entry) =>
            workRowMeta({
              item: entry.item,
              sourceLabel: source.label,
              sourceCount: 1,
              ownedLabels: [],
            })
          }
          renderSignal={() => null}
          onStale={vi.fn()}
          toastAnchor={{ current: null }}
        />,
      );
    });
    const card = view.root.find((node) => node.props["data-work-item"] !== undefined);
    // Opening Move to reads the card's transitions, as the panel already has them.
    await act(async () =>
      card.find((node) => typeof node.props.onOpenChange === "function").props.onOpenChange(true),
    );
    const rows = read(card, view.root);
    await act(async () => view.unmount());
    return rows;
  };

  it("lists the same rows in the same groups and order as the item's card's Move to", async () => {
    const view = await renderDetail(jiraItem);
    const expected = [
      "To Do (current)",
      "group: From here",
      "Backlog",
      "In Review",
      "group: Other statuses",
      "Refinement (not reachable)",
      "Done (not reachable)",
    ];
    expect(panelMenu(view)).toEqual(expected);
    expect(await cardMenu()).toEqual(expected);
    await act(async () => view.unmount());
  });

  it("lists a Markdown source's status added last where its editor puts it, as the board does", async () => {
    const editorOrder: ReadonlyArray<WorkWorkflowStatus> = [
      { id: "todo", name: "To do", status: "todo" },
      { id: "in_progress", name: "In progress", status: "in_progress" },
      { id: "done", name: "Done", status: "done" },
      { id: "cancelled", name: "Cancelled", status: "cancelled" },
      { id: "in_review", name: "In review", status: "in_progress" },
    ];
    workflow.statuses = editorOrder;
    const item = detailItem({
      capabilities: {
        ...detailItem().capabilities,
        statuses: ["todo", "in_progress", "done", "cancelled"],
      },
    });
    readDetail.mockResolvedValue({ _tag: "Success", value: item });
    const board = workBoardLayout(
      workBoardColumns([{ sourceId: ref.sourceId, statuses: editorOrder }]),
      [item],
      (entry) => entry,
    );
    expect(board.map(({ column }) => column.name)).toEqual(editorOrder.map(({ name }) => name));
    const view = await renderDetail(item);
    const expected = [
      "To do (current)",
      "group: Move to",
      "In progress",
      "Done",
      "Cancelled",
      "In review",
    ];
    expect(panelMenu(view)).toEqual(expected);
    expect(await cardMenu(item, editorOrder)).toEqual(expected);
    await act(async () => view.unmount());
  });

  /** Each row of a status menu, or the button, by its name and the status kind its mark shows. */
  const markedRows = (root: ReactTestInstance) =>
    root
      .findAll(
        (node) =>
          node.type === "button" &&
          (node.props["data-menu-item"] === true || node.props["data-menu-trigger"] === true),
      )
      .map(
        (row) =>
          `${textOf(row).replace("Not reachable from here", "")}: ${statusMarks(row).join(", ")}`,
      );

  it("marks every row and the status button by the tracker status's name and place", async () => {
    const view = await renderDetail(jiraItem);
    expect(
      markedRows(
        view.root.find(
          (node) => node.props.role === "group" && node.props["aria-label"] === "Work status",
        ),
      ),
    ).toEqual([
      "To Do: todo",
      "To Do: todo",
      "Backlog: draft",
      "In Review: review",
      "Refinement: progress-1/2",
      "Done: done",
    ]);
    await act(async () => view.unmount());
  });

  it("marks the board's column headers, the card's priority and its Move to rows", async () => {
    const marked = await cardMenu(
      detailItem({ ...jiraItem, priority: "high" }),
      jiraWorkflow,
      (card, board) => ({
        columns: board
          .findAll(
            (node) =>
              node.type === "h3" ||
              (node.type === "button" && node.props["aria-expanded"] !== undefined),
          )
          .map((header) => `${textOf(header)}: ${statusMarks(header).join(", ")}`),
        priority: priorityMarks(card),
        // The first is the card's Move to button, which is the arrow, not a status.
        rows: markedRows(card).slice(1),
      }),
    );
    expect(marked).toEqual({
      columns: [
        "To Do1: todo",
        "Backlog0: draft",
        "Refinement0: progress-1/2",
        "In Review0: review",
        "Done0: done",
      ],
      priority: ["high"],
      rows: [
        "To Do: todo",
        "Backlog: draft",
        "In Review: review",
        "Refinement: progress-1/2",
        "Done: done",
      ],
    });
  });

  it("refuses a status no transition reaches, sending nothing", async () => {
    const view = await renderDetail(jiraItem);
    const status = view.root.find(
      (node) => node.props.role === "group" && node.props["aria-label"] === "Work status",
    );
    await act(async () => buttonsNamed(status, "DoneNot reachable from here")[0]!.props.onClick());
    expect(atomCommand).not.toHaveBeenCalled();
    expect(textOf(view.root)).toContain("No Jira transition reaches Done from here.");
    await act(async () => view.unmount());
  });

  it("moves through the transition that reaches a status", async () => {
    atomCommand.mockReturnValue(new Promise(() => undefined));
    const view = await renderDetail(jiraItem);
    const status = view.root.find(
      (node) => node.props.role === "group" && node.props["aria-label"] === "Work status",
    );
    await act(async () => {
      void buttonsNamed(status, "In Review")[0]!.props.onClick();
    });
    expect(atomCommand.mock.calls[0]![0]).toMatchObject({
      input: { ref, transitionId: "31", expectedRevision: "r1" },
    });
    await act(async () => view.unmount());
  });
});

describe("Escape in an edit box of the item panel", () => {
  /** A keydown as React hands it; a consumed one reads `defaultPrevented`, which keeps the panel open. */
  const escapeKey = () => {
    const event = {
      key: "Escape",
      nativeEvent: { isComposing: false },
      defaultPrevented: false,
      preventDefault: () => {
        event.defaultPrevented = true;
      },
      stopPropagation: vi.fn(),
    };
    return event;
  };
  /** The props of each element focused, in order. */
  const focused: Array<unknown> = [];
  const renderWithFocus = async (item: WorkItemDetailValue) => {
    shownItem = item;
    focused.length = 0;
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(detail(), {
        createNodeMock: (element) =>
          element.type === "button" ? { focus: () => focused.push(element.props) } : null,
      });
    });
    return view;
  };
  const inputLabelled = (view: ReactTestRenderer, label: string) =>
    view.root.findAll(
      (node) =>
        (node.type === "input" || node.type === "textarea") && node.props["aria-label"] === label,
    );

  it("ends the title edit on its saved value and keeps the key from closing the panel", async () => {
    const view = await renderWithFocus(detailItem());
    const editTitle = () =>
      view.root.find((node) => node.type === "button" && node.props["aria-label"] === "Edit title");
    await act(async () => editTitle().props.onClick());
    await act(async () =>
      inputLabelled(view, "Title")[0]!.props.onChange({ target: { value: "Renamed" } }),
    );
    atomCommand.mockClear();
    const event = escapeKey();
    await act(async () => inputLabelled(view, "Title")[0]!.props.onKeyDown(event));
    expect(event.defaultPrevented).toBe(true);
    expect(inputLabelled(view, "Title")).toHaveLength(0);
    expect(textOf(view.root.findByType("h2"))).toBe("Ship");
    expect(atomCommand).not.toHaveBeenCalled();
    expect(focused).toEqual([editTitle().props]);
    await act(async () => view.unmount());
  });

  it("keeps a changed description, its box and the panel", async () => {
    const view = await renderWithFocus(detailItem({ body: "Old notes" }));
    const description = () => section(view, "Description");
    await act(async () => buttonsNamed(description(), "Edit")[0]!.props.onClick());
    await act(async () =>
      inputLabelled(view, "Description")[0]!.props.onChange({ target: { value: "New notes" } }),
    );
    const event = escapeKey();
    await act(async () => inputLabelled(view, "Description")[0]!.props.onKeyDown?.(event));
    expect(event.defaultPrevented).toBe(true);
    expect(inputLabelled(view, "Description")[0]!.props.value).toBe("New notes");
    expect(focused).toEqual([]);
    await act(async () => view.unmount());
  });

  it("closes the accept reason box without moving the item, focusing the status button", async () => {
    const issue = detailItem({
      kind: "code-quality",
      capabilities: {
        ...detailItem().capabilities,
        statuses: ["todo", "in_progress", "done", "cancelled"],
      },
    });
    readDetail.mockResolvedValue({ _tag: "Success", value: issue });
    const view = await renderWithFocus(issue);
    const reasonBox = () => inputLabelled(view, "Reason for accepting these issues");
    const cancelled = view.root.find(
      (node) =>
        node.type === "button" &&
        node.props["data-menu-item"] === true &&
        textOf(node) === "Cancelled",
    );
    await act(async () => cancelled.props.onClick());
    await act(async () => reasonBox()[0]!.props.onChange({ target: { value: "False positive" } }));
    atomCommand.mockClear();
    const event = escapeKey();
    await act(async () => reasonBox()[0]!.props.onKeyDown?.(event));
    expect(event.defaultPrevented).toBe(true);
    expect(reasonBox()).toHaveLength(0);
    expect(atomCommand).not.toHaveBeenCalled();
    // The node mock keeps the props it was made with, so the button is named by its role.
    expect(focused).toEqual([expect.objectContaining({ "data-menu-trigger": true })]);
    await act(async () => view.unmount());
  });

  it("leaves an unchanged description with one press, keeping the panel", async () => {
    const view = await renderWithFocus(detailItem({ body: "Old notes" }));
    const description = () => section(view, "Description");
    await act(async () => buttonsNamed(description(), "Edit")[0]!.props.onClick());
    const event = escapeKey();
    await act(async () => inputLabelled(view, "Description")[0]!.props.onKeyDown?.(event));
    expect(event.defaultPrevented).toBe(true);
    expect(inputLabelled(view, "Description")).toHaveLength(0);
    expect(focused).toEqual([buttonsNamed(description(), "Edit")[0]!.props]);
    await act(async () => view.unmount());
  });
});
