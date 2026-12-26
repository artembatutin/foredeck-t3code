import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { workItemLinkTarget } from "@t3tools/client-runtime/fd/work-management";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  type WorkProposal,
  type WorkProposalEntry,
  WorkProposalEntryId,
  WorkProposalId,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";

const mocks = vi.hoisted(() => ({
  proposal: null as unknown,
  writable: true,
  sourceKind: "jira",
  features: new Set<string>(["proposals"]),
  navigate: vi.fn(),
  commands: {
    save: vi.fn(),
    create: vi.fn(),
    close: vi.fn(),
  },
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource, T: passthrough };
});
vi.mock("../../components/ui/button", () => ({
  Button: ({ render: _render, ...props }: { render?: unknown }) => <button {...props} />,
}));
vi.mock("../../components/ui/badge", () => ({
  Badge: ({ children }: { children?: ReactNode }) => <span data-badge>{children}</span>,
}));
vi.mock("../../components/ui/checkbox", () => ({
  Checkbox: ({
    onCheckedChange,
    checked,
    ...props
  }: {
    onCheckedChange: (checked: boolean) => void;
    checked: boolean;
  }) => (
    <input
      type="checkbox"
      checked={checked}
      onChange={() => onCheckedChange(!checked)}
      {...props}
    />
  ),
}));
vi.mock("../../components/ui/switch", () => ({
  Switch: ({
    onCheckedChange,
    checked,
    ...props
  }: {
    onCheckedChange: (checked: boolean) => void;
    checked: boolean;
  }) => (
    <input
      type="checkbox"
      role="switch"
      checked={checked}
      onChange={() => onCheckedChange(!checked)}
      {...props}
    />
  ),
}));
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ render }: { render: ReactNode }) => render,
  TooltipPopup: () => null,
}));
vi.mock("../../components/ui/input", () => ({ Input: (props: object) => <input {...props} /> }));
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => <textarea {...props} />,
}));
vi.mock("../../components/ui/alert", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Alert: Pass, AlertAction: Pass, AlertDescription: Pass };
});
vi.mock("../../components/ui/alert-dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    AlertDialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div data-dialog>{children}</div> : null,
    AlertDialogClose: Pass,
    AlertDialogDescription: Pass,
    AlertDialogFooter: Pass,
    AlertDialogHeader: Pass,
    AlertDialogPopup: Pass,
    AlertDialogTitle: Pass,
  };
});
vi.mock("../../composerDraftStore", () => ({ useComposerDraftStore: { getState: () => ({}) } }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: { kind: string } | null) => ({
    data:
      atom?.kind === "proposal"
        ? { proposal: mocks.proposal }
        : { sources: [{ sourceId: SOURCE, label: "Platform Jira", kind: mocks.sourceKind }] },
    error: null,
  }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: "save" | "create" | "close") => mocks.commands[command],
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("./WorkMarkdown", () => ({
  WorkMarkdown: ({ text }: { text: string }) => <div data-markdown>{text}</div>,
}));
vi.mock("./state", () => ({
  useWorkReadable: () => true,
  useWorkSupport: () => new Map([[ENVIRONMENT, { features: mocks.features }]]),
  useWorkWritable: () => mocks.writable,
  workCommands: { saveProposal: "save", createProposalItems: "create", closeProposal: "close" },
  workEnvironment: {
    proposal: () => ({ kind: "proposal" }),
    sources: () => ({ kind: "sources" }),
  },
}));
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useRightPanelStore } from "../../rightPanelStore";
import { dropWorkProposalDraft } from "./proposalDraft";
import { ProposalItemPanel } from "./ProposalItemPanel";
import { ThreadProposalCard } from "./ThreadProposalCard";

const ENVIRONMENT = EnvironmentId.make("env-1");
const SOURCE = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const threadRef = { environmentId: ENVIRONMENT, threadId: ThreadId.make("thread-1") };
const id = (name: string) => WorkProposalEntryId.make(name);
const entry = (name: string, over: Partial<WorkProposalEntry> = {}): WorkProposalEntry => ({
  id: id(name),
  title: `Title ${name}`,
  body: `Body ${name}`,
  after: [],
  selected: true,
  ...over,
});
const proposal = (
  entries: ReadonlyArray<WorkProposalEntry>,
  over: Partial<WorkProposal> = {},
): WorkProposal => ({
  id: WorkProposalId.make("p1"),
  threadId: threadRef.threadId,
  projectId: ProjectId.make("project-1"),
  sourceId: SOURCE,
  parent: WorkItemId.make("PLAT-1"),
  revision: 2,
  state: "open",
  entries,
  createdAt: "2026-12-07T00:00:00.000Z",
  updatedAt: "2026-12-07T00:00:00.000Z",
  ...over,
});
const createdOutcome = (key: string) =>
  ({
    type: "created",
    ref: { sourceId: SOURCE, itemId: WorkItemId.make(key) },
    key,
    url: null,
  }) as const;

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const buttons = (view: ReactTestRenderer) => view.root.findAll((node) => node.type === "button");
const button = (view: ReactTestRenderer, text: string) => {
  const found = buttons(view).find((node) => textOf(node) === text);
  if (found === undefined) throw new Error(`No button "${text}"`);
  return found;
};
const rowsOf = (view: ReactTestRenderer) => view.root.findAll((node) => node.type === "li");

/** The panel as the right panel renders it: for the proposal tab the store holds. */
function Panel() {
  const surface = useRightPanelStore((state) =>
    state.byThreadKey[scopedThreadKey(threadRef)]?.surfaces.find(
      (each) => each.kind === "proposal-item",
    ),
  );
  return surface?.kind === "proposal-item" ? (
    <section data-panel>
      <ProposalItemPanel panelRef={threadRef} surface={surface} />
    </section>
  ) : null;
}

let view: ReactTestRenderer | null = null;
/** The card beside the panel, with the card's row `position` chosen. */
const render = async (position: number) => {
  await act(async () => {
    view = create(
      <>
        <ThreadProposalCard threadRef={threadRef} />
        <Panel />
      </>,
    );
  });
  const [title] = rowsOf(view!)[position - 1]!.findAll((node) => node.type === "button");
  await act(async () => title!.props.onClick());
  return view!;
};
const panel = (view: ReactTestRenderer) =>
  view.root.find((node) => node.type === "section" && node.props["data-panel"] === true);
const panelButton = (view: ReactTestRenderer, text: string) => {
  const found = panel(view).findAll((node) => node.type === "button" && textOf(node) === text)[0];
  if (found === undefined) throw new Error(`No panel button "${text}"`);
  return found;
};
const panelButtons = (view: ReactTestRenderer) =>
  panel(view)
    .findAll((node) => node.type === "button")
    .map(textOf);
const markdown = (view: ReactTestRenderer) =>
  panel(view)
    .findAll((node) => node.props["data-markdown"] === true)
    .map(textOf);
const editors = (view: ReactTestRenderer) =>
  panel(view).findAll(
    (node) => (node.type === "input" && node.props.role !== "switch") || node.type === "textarea",
  );
/** The input under the panel field labelled `name`, or undefined when the field is not shown. */
const field = (view: ReactTestRenderer, name: string) =>
  panel(view)
    .findAll(
      (node) =>
        node.type === "label" &&
        node.findAll((child) => child.type === "span" && textOf(child) === name).length > 0,
    )[0]
    ?.findByType("input");
const include = (view: ReactTestRenderer) =>
  panel(view).findAll((node) => node.props.role === "switch" && node.type === "input")[0];

beforeEach(() => {
  mocks.writable = true;
  mocks.sourceKind = "jira";
  mocks.features = new Set(["proposals"]);
  for (const command of Object.values(mocks.commands)) command.mockReset();
  mocks.navigate.mockReset();
});
afterEach(async () => {
  if (view !== null) await act(async () => view!.unmount());
  view = null;
  dropWorkProposalDraft(ENVIRONMENT, WorkProposalId.make("p1"));
  useRightPanelStore.setState({ byThreadKey: {} });
});

const panelSurfaces = () =>
  useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)]?.surfaces ?? [];

it("renders the chosen item's description, and Edit shows the editors until Done", async () => {
  mocks.proposal = proposal([entry("a", { type: "Story" }), entry("b", { after: [id("a")] })]);
  const view = await render(2);
  expect(textOf(panel(view))).toContain("2 of 2");
  expect(panel(view).findByType("h2").children).toEqual(["Title b"]);
  expect(textOf(panel(view))).toContain("after 1");
  expect(markdown(view)).toEqual(["Body b"]);
  expect(editors(view)).toEqual([]);

  await act(async () => panelButton(view, "Edit").props.onClick());
  expect(markdown(view)).toEqual([]);
  const values = editors(view).map((node) => node.props.value);
  // Title, type (the source is Jira), the one comes-after choice, and the description.
  expect(values).toContain("Title b");
  expect(values).toContain("");
  expect(values).toContain("Body b");
  expect(textOf(panel(view))).toContain("Comes after");

  await act(async () => panelButton(view, "Done").props.onClick());
  expect(editors(view)).toEqual([]);
  expect(markdown(view)).toEqual(["Body b"]);
});

it("Include is the row's checkbox: both change the one shared draft", async () => {
  mocks.proposal = proposal([entry("a"), entry("b")]);
  const view = await render(1);
  const rowBox = () => rowsOf(view)[0]!.findAll((node) => node.type === "input")[0]!;
  expect(include(view)!.props.checked).toBe(true);

  await act(async () => include(view)!.props.onChange());
  expect(include(view)!.props.checked).toBe(false);
  expect(rowBox().props.checked).toBe(false);
  expect(button(view, "Create 1").props.disabled).toBe(false);

  await act(async () => rowBox().props.onChange());
  expect(include(view)!.props.checked).toBe(true);
});

it("Next and Previous step through the items in the one tab and stop at the ends", async () => {
  mocks.proposal = proposal([entry("a"), entry("b"), entry("c")]);
  const view = await render(1);
  expect(panelButton(view, "Previous").props.disabled).toBe(true);
  await act(async () => panelButton(view, "Next").props.onClick());
  expect(markdown(view)).toEqual(["Body b"]);
  expect(button(view, "Title b").props["aria-current"]).toBe("true");
  await act(async () => panelButton(view, "Next").props.onClick());
  expect(markdown(view)).toEqual(["Body c"]);
  expect(panelButton(view, "Next").props.disabled).toBe(true);
  await act(async () => panelButton(view, "Previous").props.onClick());
  expect(markdown(view)).toEqual(["Body b"]);
  expect(panelSurfaces()).toHaveLength(1);
});

it("edits in the panel go to the card's draft, and the panel's Save sends it", async () => {
  mocks.proposal = proposal([entry("a"), entry("b")]);
  const view = await render(2);
  expect(panelButtons(view)).not.toContain("Save");
  await act(async () => panelButton(view, "Edit").props.onClick());
  const title = editors(view).find((node) => node.props.value === "Title b")!;
  await act(async () => title.props.onChange({ target: { value: "Renamed b" } }));
  // The card's row and its unsaved state follow.
  expect(textOf(rowsOf(view)[1]!)).toContain("Renamed b");
  // Create saves the edits first, so it stays open, and no hint asks for a save.
  expect(button(view, "Create 2").props.disabled).toBe(false);
  expect(textOf(view.root)).not.toContain("Save your edits to create.");

  mocks.commands.save.mockResolvedValue({
    _tag: "Success",
    value: {
      proposal: proposal([entry("a"), entry("b", { title: "Renamed b" })], { revision: 3 }),
      stale: false,
    },
  });
  await act(async () => panelButton(view, "Save").props.onClick());
  expect(mocks.commands.save).toHaveBeenCalledWith({
    environmentId: ENVIRONMENT,
    input: {
      proposalId: "p1",
      expectedRevision: 2,
      entries: [
        { id: "a", title: "Title a", body: "Body a", after: [], selected: true },
        { id: "b", title: "Renamed b", body: "Body b", after: [], selected: true },
      ],
    },
  });
  expect(button(view, "Create 2").props.disabled).toBe(false);
});

it("shows the Estimate field where Type shows, holding the entry's estimate", async () => {
  mocks.proposal = proposal([entry("a", { type: "Story", estimate: "1d 4h" }), entry("b")]);
  let view = await render(1);
  await act(async () => panelButton(view, "Edit").props.onClick());
  expect(field(view, "Type")?.props.value).toBe("Story");
  expect(field(view, "Estimate")?.props.value).toBe("1d 4h");
  await act(async () => view.unmount());

  mocks.sourceKind = "markdown";
  mocks.proposal = proposal([entry("a"), entry("b")]);
  view = await render(1);
  await act(async () => panelButton(view, "Edit").props.onClick());
  expect(field(view, "Title")).toBeDefined();
  expect(field(view, "Type")).toBeUndefined();
  expect(field(view, "Estimate")).toBeUndefined();
});

it("saves a valid estimate edit, and clears an emptied one", async () => {
  mocks.proposal = proposal([entry("a", { estimate: "2h" }), entry("b", { estimate: "4h" })]);
  const view = await render(1);
  await act(async () => panelButton(view, "Edit").props.onClick());
  await act(async () => field(view, "Estimate")!.props.onChange({ target: { value: "1d 4h" } }));
  await act(async () => panelButton(view, "Next").props.onClick());
  await act(async () => panelButton(view, "Edit").props.onClick());
  await act(async () => field(view, "Estimate")!.props.onChange({ target: { value: "" } }));
  mocks.commands.save.mockResolvedValue({
    _tag: "Success",
    value: { proposal: proposal([entry("a", { estimate: "1d 4h" }), entry("b")]), stale: false },
  });
  await act(async () => panelButton(view, "Save").props.onClick());
  expect(mocks.commands.save).toHaveBeenCalledWith({
    environmentId: ENVIRONMENT,
    input: {
      proposalId: "p1",
      expectedRevision: 2,
      entries: [
        { id: "a", title: "Title a", body: "Body a", estimate: "1d 4h", after: [], selected: true },
        { id: "b", title: "Title b", body: "Body b", estimate: null, after: [], selected: true },
      ],
    },
  });
});

it("does not save an estimate that does not fit, and the field says the form", async () => {
  mocks.proposal = proposal([entry("a", { estimate: "2h" })]);
  const view = await render(1);
  await act(async () => panelButton(view, "Edit").props.onClick());
  const form = "Use weeks, days, hours and minutes, largest first, such as 1d 4h.";
  expect(textOf(panel(view))).not.toContain(form);
  await act(async () => field(view, "Estimate")!.props.onChange({ target: { value: "4 hours" } }));
  expect(field(view, "Estimate")!.props["aria-invalid"]).toBe(true);
  expect(textOf(panel(view))).toContain(form);
  expect(panelButton(view, "Save").props.disabled).toBe(true);
  await act(async () => panelButton(view, "Save").props.onClick());
  expect(mocks.commands.save).not.toHaveBeenCalled();
});

it("shows a created item's key and a link to Work, with no editors", async () => {
  mocks.proposal = proposal([entry("a", { outcome: createdOutcome("PLAT-2") }), entry("b")]);
  const view = await render(1);
  expect(textOf(panel(view))).toContain("PLAT-2");
  expect(panelButtons(view)).not.toContain("Edit");
  expect(include(view)).toBeUndefined();
  await act(async () => panelButton(view, "Open in Work").props.onClick());
  expect(mocks.navigate).toHaveBeenCalledWith(
    workItemLinkTarget({
      environmentId: ENVIRONMENT,
      projectId: ProjectId.make("project-1"),
      ref: { sourceId: SOURCE, itemId: WorkItemId.make("PLAT-2") },
    }),
  );
});

it("shows a read-only connection the item without Include, Edit or Save", async () => {
  mocks.writable = false;
  mocks.proposal = proposal([entry("a"), entry("b")]);
  const view = await render(1);
  expect(markdown(view)).toEqual(["Body a"]);
  expect(include(view)).toBeUndefined();
  for (const text of ["Edit", "Save"]) expect(panelButtons(view)).not.toContain(text);
});

it("closes its tab when its item is removed or the proposal closes", async () => {
  mocks.proposal = proposal([entry("a"), entry("b")]);
  const view = await render(2);
  await act(async () => panelButton(view, "Edit").props.onClick());
  await act(async () =>
    panel(view)
      .find((node) => node.type === "button" && node.props["aria-label"] === "Remove item 2")
      .props.onClick(),
  );
  expect(panelSurfaces()).toEqual([]);

  await act(async () => button(view, "Title a").props.onClick());
  expect(panelSurfaces()).toHaveLength(1);
  mocks.proposal = proposal([entry("a"), entry("b")], { state: "closed", revision: 3 });
  await act(async () => view.update(<Panel />));
  expect(panelSurfaces()).toEqual([]);
});
