import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { workItemLinkTarget } from "@t3tools/client-runtime/fd/work-management";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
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
  features: new Set<string>(["proposals"]),
  navigate: vi.fn(),
  commands: {
    save: vi.fn(),
    create: vi.fn(),
    close: vi.fn(),
  },
  startTurn: vi.fn(),
  setPrompt: vi.fn(),
  openSavedPromptSettings: vi.fn(),
  savedPrompts: [] as Array<{ id: string; name: string; prompt: string }>,
  thread: { status: "idle" as string },
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mFallback, T: passthrough };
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
vi.mock("../../components/ui/toggle", () => ({
  Toggle: ({
    pressed,
    onPressedChange,
    children,
    disabled,
  }: {
    pressed: boolean;
    onPressedChange: (pressed: boolean) => void;
    children?: ReactNode;
    disabled?: boolean;
  }) => (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      onClick={() => onPressedChange(!pressed)}
    >
      {children}
    </button>
  ),
}));
vi.mock("../../composerDraftStore", () => ({
  useComposerDraftStore: {
    getState: () => ({
      getComposerDraft: () => ({ prompt: "My own draft" }),
      setPrompt: mocks.setPrompt,
    }),
  },
}));
vi.mock("../../state/entities", () => ({
  useProject: () => ({ id: "project-1", environmentId: "env-1" }),
  useThreadShell: () => ({
    runtime: { status: mocks.thread.status, activeRunId: null },
    modelSelection: { instanceId: "claudeAgent", model: "sonnet" },
    runtimeMode: "full-access",
    interactionMode: "default",
  }),
}));
vi.mock("../../state/threads", () => ({ threadEnvironment: { startTurn: "startTurn" } }));
vi.mock("../../state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => mocks.startTurn,
}));
vi.mock("../saved-prompts", () => ({
  useSavedPrompts: () => ({
    prompts: mocks.savedPrompts,
    openSettings: mocks.openSavedPromptSettings,
  }),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: { kind: string } | null) => ({
    data:
      atom?.kind === "proposal"
        ? { proposal: mocks.proposal }
        : { sources: [{ sourceId: SOURCE, label: "Platform Jira", kind: "jira" }] },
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

let view: ReactTestRenderer | null = null;
const render = async () => {
  await act(async () => {
    view = create(<ThreadProposalCard threadRef={threadRef} />);
  });
  return view!;
};

beforeEach(() => {
  mocks.writable = true;
  mocks.features = new Set(["proposals"]);
  for (const command of Object.values(mocks.commands)) command.mockReset();
  mocks.navigate.mockReset();
  mocks.startTurn.mockReset();
  mocks.setPrompt.mockReset();
  mocks.openSavedPromptSettings.mockReset();
  mocks.savedPrompts = [];
  mocks.thread.status = "idle";
});
afterEach(async () => {
  if (view !== null) await act(async () => view!.unmount());
  view = null;
  dropWorkProposalDraft(ENVIRONMENT, WorkProposalId.make("p1"));
  useRightPanelStore.setState({ byThreadKey: {} });
});

const panelSurfaces = () =>
  useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)]?.surfaces ?? [];

it("renders nothing without a proposal, for a closed one, or on a server without proposals", async () => {
  mocks.proposal = null;
  expect((await render()).toJSON()).toBeNull();
  await act(async () => view!.unmount());

  mocks.proposal = proposal([entry("a")], { state: "closed" });
  view = null;
  expect((await render()).toJSON()).toBeNull();
  await act(async () => view!.unmount());

  mocks.proposal = proposal([entry("a")]);
  mocks.features = new Set();
  view = null;
  expect((await render()).toJSON()).toBeNull();
});

it("lists each entry on one line with its position, type and dependencies, without its description", async () => {
  mocks.proposal = proposal([
    entry("a", { type: "Story" }),
    entry("b"),
    entry("c", { after: [id("a"), id("b")] }),
  ]);
  const card = await render();
  const header = card.root.findByType("h3");
  expect(textOf(header)).toBe("Proposed items · 3");
  expect(textOf(card.root)).toContain("PLAT-1");
  expect(textOf(card.root)).toContain("Platform Jira");
  const rows = rowsOf(card).map(textOf);
  expect(rows[0]).toBe("1.Title aStory");
  expect(rows[1]).toBe("2.Title b");
  expect(rows[2]).toBe("3.Title cafter 1, 2");
  expect(textOf(card.root)).not.toContain("Body");
  expect(card.root.findAll((node) => node.type === "textarea")).toEqual([]);
  // Up to twelve rows the list takes the height it needs.
  expect(card.root.findByType("ol").props.className).toBeUndefined();

  // Folded, the card is its header line.
  await act(async () =>
    buttons(card)
      .find((node) => node.props["aria-label"] === "Fold proposed items")!
      .props.onClick(),
  );
  expect(rowsOf(card)).toHaveLength(0);
});

it("shows a row's estimate after its type, also once created, and nothing without one", async () => {
  mocks.proposal = proposal([
    entry("a", { type: "Story", estimate: "1d 4h" }),
    entry("b"),
    entry("c", { estimate: "30m", outcome: createdOutcome("PLAT-3") }),
  ]);
  const rows = rowsOf(await render()).map(textOf);
  expect(rows[0]).toBe("1.Title aStory1d 4h");
  expect(rows[1]).toBe("2.Title b");
  expect(rows[2]).toBe("3.Title c30mPLAT-3");
});

it("scrolls the list only past twelve rows", async () => {
  mocks.proposal = proposal(Array.from({ length: 13 }, (_, index) => entry(`e${index}`)));
  const card = await render();
  expect(card.root.findByType("ol").props.className).toContain("overflow-y-auto");
});

it("opens a chosen title in the right panel's one proposal tab and marks its row", async () => {
  mocks.proposal = proposal([entry("a"), entry("b")]);
  const card = await render();
  await act(async () => button(card, "Title b").props.onClick());
  expect(panelSurfaces()).toEqual([
    {
      id: "proposal-item",
      kind: "proposal-item",
      threadId: "thread-1",
      proposalId: "p1",
      entryId: "b",
      position: 2,
    },
  ]);
  expect(button(card, "Title b").props["aria-current"]).toBe("true");
  expect(button(card, "Title a").props["aria-current"]).toBeUndefined();

  await act(async () => button(card, "Title a").props.onClick());
  expect(panelSurfaces()).toHaveLength(1);
  expect(panelSurfaces()[0]).toMatchObject({ entryId: "a", position: 1 });
  expect(button(card, "Title a").props["aria-current"]).toBe("true");
  expect(button(card, "Title b").props["aria-current"]).toBeUndefined();
});

it("toggles a row's checkbox without opening anything", async () => {
  mocks.proposal = proposal([entry("a"), entry("b")]);
  const card = await render();
  const [checkbox] = rowsOf(card)[0]!.findAll((node) => node.type === "input");
  await act(async () => checkbox!.props.onChange());
  expect(rowsOf(card)[0]!.findAll((node) => node.type === "input")[0]!.props.checked).toBe(false);
  expect(panelSurfaces()).toEqual([]);
});

it("cuts a long note to one line until More shows it whole", async () => {
  const note = "First line of the agent's note.\nSecond line with the rest.";
  mocks.proposal = proposal([entry("a")], { note });
  const card = await render();
  const paragraph = () => card.root.find((node) => node.type === "p" && textOf(node) === note);
  expect(paragraph().props.className).toContain("truncate");
  await act(async () => button(card, "More").props.onClick());
  expect(paragraph().props.className).not.toContain("truncate");
  expect(paragraph().props.className).toContain("whitespace-pre-wrap");
  await act(async () => button(card, "Less").props.onClick());
  expect(paragraph().props.className).toContain("truncate");
});

it("disables Create reading Nothing selected when nothing is left to create", async () => {
  mocks.proposal = proposal([
    entry("a", { outcome: createdOutcome("PLAT-2") }),
    entry("b", { selected: false }),
  ]);
  const card = await render();
  const create = button(card, "Nothing selected");
  expect(create.props.disabled).toBe(true);
  expect(buttons(card).map(textOf)).not.toContain("Create 0");
});

it("disables Create with unsaved edits and creates only the selected rows without an item", async () => {
  mocks.proposal = proposal([
    entry("a", { outcome: createdOutcome("PLAT-2") }),
    entry("b"),
    entry("c", { selected: false }),
  ]);
  const card = await render();
  expect(button(card, "Create 1").props.disabled).toBe(false);

  // Selecting row 3 is an unsaved edit, which holds Create until it is saved or undone.
  const selectC = () => rowsOf(card)[2]!.findAll((node) => node.type === "input")[0]!;
  await act(async () => selectC().props.onChange());
  expect(button(card, "Create 2").props.disabled).toBe(true);
  expect(button(card, "Save").props.disabled).toBe(false);
  await act(async () => selectC().props.onChange());
  expect(button(card, "Create 1").props.disabled).toBe(false);

  const created = proposal(
    [
      entry("a", { outcome: createdOutcome("PLAT-2") }),
      entry("b", { outcome: createdOutcome("PLAT-3") }),
      entry("c", { selected: false }),
    ],
    { revision: 3 },
  );
  mocks.commands.create.mockResolvedValue({
    _tag: "Success",
    value: { proposal: created, stale: false },
  });
  await act(async () => button(card, "Create 1").props.onClick());
  expect(mocks.commands.create).toHaveBeenCalledWith({
    environmentId: ENVIRONMENT,
    input: { proposalId: "p1", expectedRevision: 2 },
  });
});

it("links a created row to its item and marks a failed row with its message", async () => {
  mocks.proposal = proposal([
    entry("a", { outcome: createdOutcome("PLAT-2") }),
    entry("b", { outcome: { type: "failed", message: "Jira refused: no such type." } }),
    entry("c", {
      after: [id("b")],
      outcome: { type: "failed", message: "Not tried" },
    }),
  ]);
  const card = await render();
  const rows = rowsOf(card);
  const problem = (row: ReactTestInstance) =>
    row.find((node) => node.type === "span" && node.props.role === "img").props["aria-label"];
  // A created row has no checkbox, a failed one stays selected for another try.
  expect(rows[0]!.findAll((node) => node.type === "input")).toHaveLength(0);
  expect(rows[1]!.findAll((node) => node.type === "input")[0]!.props.checked).toBe(true);
  expect(problem(rows[1]!)).toBe("Jira refused: no such type.");
  expect(problem(rows[2]!)).toBe("Not tried: item 2 was not created.");

  await act(async () => button(card, "PLAT-2").props.onClick());
  expect(mocks.navigate).toHaveBeenCalledWith(
    workItemLinkTarget({
      environmentId: ENVIRONMENT,
      projectId: ProjectId.make("project-1"),
      ref: { sourceId: SOURCE, itemId: WorkItemId.make("PLAT-2") },
    }),
  );
});

it("shows a read-only connection the list without checkboxes or buttons", async () => {
  mocks.writable = false;
  mocks.proposal = proposal([entry("a", { type: "Story" }), entry("b")]);
  const card = await render();
  expect(rowsOf(card)).toHaveLength(2);
  expect(card.root.findAll((node) => node.type === "input" || node.type === "textarea")).toEqual(
    [],
  );
  const labels = buttons(card).map(textOf);
  for (const text of ["Create 2", "Save", "Ask for changes", "Close"]) {
    expect(labels).not.toContain(text);
  }
});

const askPanel = (view: ReactTestRenderer) =>
  view.root.find(
    (node) => node.props.role === "group" && node.props["aria-label"] === "Ask for changes",
  );
const savedPrompts = [
  { id: "migration", name: "Migration", prompt: "Add the database migration." },
  { id: "style", name: "Code style", prompt: "Follow the code style guide." },
  { id: "contract", name: "Contract", prompt: "Keep the contract we agreed on." },
];
const typeNote = async (view: ReactTestRenderer, text: string) =>
  act(async () =>
    askPanel(view)
      .findByType("textarea")
      .props.onChange({ target: { value: text } }),
  );

it("asks for changes with two saved prompts in pick order and a note, leaving the composer alone", async () => {
  mocks.savedPrompts = savedPrompts;
  mocks.proposal = proposal([entry("a"), entry("b")]);
  mocks.startTurn.mockResolvedValue({ _tag: "Success", value: undefined });
  const card = await render();
  await act(async () => button(card, "Ask for changes").props.onClick());
  const panel = askPanel(card);
  expect(
    panel
      .findAll((node) => node.type === "button" && node.props["aria-pressed"] !== undefined)
      .map(textOf),
  ).toEqual(["Migration", "Code style", "Contract"]);
  expect(button(card, "Send").props.disabled).toBe(true);

  await act(async () => button(card, "Code style").props.onClick());
  await act(async () => button(card, "Migration").props.onClick());
  expect(button(card, "Code style").props["aria-pressed"]).toBe(true);
  expect(button(card, "Contract").props["aria-pressed"]).toBe(false);
  await typeNote(card, "Split item 2.");
  await act(async () => button(card, "Send").props.onClick());

  expect(mocks.startTurn).toHaveBeenCalledTimes(1);
  const { environmentId, input } = mocks.startTurn.mock.calls[0]![0];
  expect(environmentId).toBe(ENVIRONMENT);
  expect(input).toMatchObject({
    threadId: "thread-1",
    modelSelection: { instanceId: "claudeAgent", model: "sonnet" },
    runtimeMode: "full-access",
    interactionMode: "default",
    message: { role: "user", attachments: [] },
  });
  const text: string = input.message.text;
  expect(text.startsWith("Please revise the proposed items")).toBe(true);
  expect(text).toContain("1. [x] Title a\n2. [x] Title b\nWhat to change:");
  expect(
    text.endsWith(
      "What to change:\n\nFollow the code style guide.\n\nAdd the database migration.\n\nSplit item 2.",
    ),
  ).toBe(true);
  expect(text).not.toContain("Keep the contract");
  expect(mocks.setPrompt).not.toHaveBeenCalled();
  // Sent, the panel closes.
  expect(
    card.root.findAll(
      (node) => node.props.role === "group" && node.props["aria-label"] === "Ask for changes",
    ),
  ).toEqual([]);
});

it("holds Send while the thread is working, and Cancel closes the panel without sending", async () => {
  mocks.savedPrompts = savedPrompts;
  mocks.thread.status = "running";
  mocks.proposal = proposal([entry("a")]);
  const card = await render();
  await act(async () => button(card, "Ask for changes").props.onClick());
  await typeNote(card, "Merge them.");
  expect(button(card, "Send").props.disabled).toBe(true);
  expect(textOf(askPanel(card))).toContain("The agent is working. Send once it finishes.");

  await act(async () => button(card, "Cancel").props.onClick());
  expect(
    card.root.findAll(
      (node) => node.props.role === "group" && node.props["aria-label"] === "Ask for changes",
    ),
  ).toEqual([]);
  expect(mocks.startTurn).not.toHaveBeenCalled();
  expect(mocks.setPrompt).not.toHaveBeenCalled();
  // Opened again, the panel keeps nothing from before.
  await act(async () => button(card, "Ask for changes").props.onClick());
  expect(askPanel(card).findByType("textarea").props.value).toBe("");
});

it("links a project without saved prompts to its settings and still sends a note", async () => {
  mocks.proposal = proposal([entry("a")]);
  mocks.startTurn.mockResolvedValue({ _tag: "Success", value: undefined });
  const card = await render();
  await act(async () => button(card, "Ask for changes").props.onClick());
  expect(textOf(askPanel(card))).toContain("No saved prompts for this project yet.");
  await act(async () => button(card, "Add them in project settings").props.onClick());
  expect(mocks.openSavedPromptSettings).toHaveBeenCalledTimes(1);

  await typeNote(card, "Use one item.");
  await act(async () => button(card, "Send").props.onClick());
  expect(
    mocks.startTurn.mock.calls[0]![0].input.message.text.endsWith(
      "What to change:\n\nUse one item.",
    ),
  ).toBe(true);
});
