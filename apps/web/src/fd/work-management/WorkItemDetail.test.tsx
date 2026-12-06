import { isValidElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vite-plus/test";
import { beginWorkDraft, settleWorkDraft } from "@t3tools/client-runtime/fd/work-management";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  type WorkItemDetail as WorkItemDetailValue,
  WorkItemId,
  type WorkItemSummary,
  WorkSourceId,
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
    useMessages: () => gt.mFallback,
    T: passthrough,
    Var: passthrough,
  };
});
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
    MenuItem: Pass,
    MenuPopup: () => null,
    MenuRadioGroup: Pass,
    MenuRadioItem: Pass,
    MenuRadioItemIndicator: () => null,
    MenuTrigger: ({ children }: { children?: ReactNode }) => <button>{children}</button>,
  };
});
vi.mock("../../components/ui/spinner", () => ({ Spinner: () => null }));
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => <textarea {...props} />,
}));
vi.mock("../../components/ui/toast", () => ({}));
vi.mock("../../composerDraftStore", () => ({ useComposerDraftStore: {} }));
vi.mock("../../hooks/useHandleNewThread", () => ({ useNewThreadHandler: () => vi.fn() }));
vi.mock("../../state/entities", () => ({
  useThreadShells: () => [],
  useAllEnvironmentShellsBootstrapped: () => true,
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: shownItem,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("../../lib/utils", () => ({
  cn: (...names: unknown[]) => names.filter(Boolean).join(" "),
  randomUUID: () => "uuid",
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../threadRoutes", () => ({}));
vi.mock("../list-rows", () => ({ FdRelativeTime: () => null }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("./LinkThreadDialog", () => ({ LinkThreadDialog: () => null }));
vi.mock("./shared", () => ({
  SOURCE_KIND_LABELS: { markdown: "Markdown" },
  STATUS_LABELS: { todo: "To do" },
  WorkStatusBadge: () => null,
}));
vi.mock("./StartWorkThreadDialog", () => ({ StartWorkThreadDialog: () => null }));
vi.mock("./state", () => ({
  useWorkWritable: () => true,
  workCommands: {},
  workEnvironment: { detail: () => null },
}));
vi.mock("./WorkItemFields", () => ({
  PRIORITY_LABELS: {},
  WorkItemFieldControls: () => null,
  WorkRelationshipEditor: ({ field }: { field: string }) => <div data-editor={field} />,
}));
vi.mock("./WorkMarkdown", () => ({ WorkMarkdown: () => null }));
vi.mock("./useWorkToasts", () => ({ useWorkToasts: () => ({ add: vi.fn() }) }));
vi.mock("./removeWorkLabel", () => ({ removeWorkLabel: vi.fn() }));
import { DraftConflict, WorkItemDetail } from "./WorkItemDetail";

const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};
let shownItem: WorkItemDetailValue | null = null;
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

const renderDetail = async (item: WorkItemDetailValue) => {
  shownItem = item;
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkItemDetail
        environmentId={EnvironmentId.make("env")}
        projectId={ProjectId.make("project")}
        itemRef={ref}
        onClose={vi.fn()}
      />,
    );
  });
  return view;
};
const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const buttonsNamed = (root: ReactTestInstance, name: string) =>
  root.findAll((node) => node.type === "button" && textOf(node) === name);
const section = (view: ReactTestRenderer, label: string) =>
  view.root.find((node) => node.type === "section" && node.props["aria-label"] === label);
const editors = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.type === "div" && node.props["data-editor"] !== undefined);

it("shows one Add parent or blocker button, not the editors, until it is pressed", async () => {
  const view = await renderDetail(detailItem());
  const relationships = section(view, "Relationships");
  expect(buttonsNamed(relationships, "Add parent or blocker")).toHaveLength(1);
  expect(editors(view)).toHaveLength(0);
  await act(async () => buttonsNamed(relationships, "Add parent or blocker")[0]!.props.onClick());
  expect(editors(view).map((node) => node.props["data-editor"])).toEqual(["parent", "blockedBy"]);
  expect(buttonsNamed(view.root, "Add parent or blocker")).toHaveLength(0);
  await act(async () => view.unmount());
});

it("keeps the relationship editors open once the item has a parent or blockers", async () => {
  const view = await renderDetail(detailItem({ blockedBy: [WorkItemId.make("fd-aaaaaa")] }));
  expect(buttonsNamed(view.root, "Add parent or blocker")).toHaveLength(0);
  expect(editors(view)).toHaveLength(2);
  await act(async () => view.unmount());
});

it("puts the thread actions in the Linked threads section, which says None yet. when empty", async () => {
  const view = await renderDetail(detailItem());
  const linked = section(view, "Linked threads");
  for (const name of ["Start", "Add to prompt", "Link to a thread"]) {
    expect(buttonsNamed(linked, name)).toHaveLength(1);
    expect(buttonsNamed(view.root, name)).toHaveLength(1);
  }
  expect(textOf(linked)).toContain("None yet.");
  await act(async () => view.unmount());
});

it("shows the item's labels in the status row, with Add label revealing the label field", async () => {
  const view = await renderDetail(detailItem({ labels: ["ui", "fd"] }));
  const status = view.root.find(
    (node) => node.props.role === "group" && node.props["aria-label"] === "Work status",
  );
  expect(textOf(status)).toContain("ui");
  expect(textOf(status)).toContain("fd");
  expect(view.root.findAll((node) => node.props["aria-label"] === "Labels")).toHaveLength(0);
  expect(status.findAll((node) => node.type === "input")).toHaveLength(0);
  await act(async () => buttonsNamed(status, "Add label")[0]!.props.onClick());
  expect(
    status.findAll((node) => node.type === "input" && node.props["aria-label"] === "Add label"),
  ).toHaveLength(1);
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
