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
});
afterEach(async () => {
  if (view !== null) await act(async () => view!.unmount());
  view = null;
});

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

it("lists each entry with its position, type and dependencies under a header", async () => {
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

  // A row opens in place with its body; only one is open at a time.
  await act(async () => button(card, "Title a").props.onClick());
  expect(card.root.findAll((node) => node.props["data-markdown"] === true)).toHaveLength(1);
  await act(async () => button(card, "Title b").props.onClick());
  const open = card.root.findAll((node) => node.props["data-markdown"] === true);
  expect(open.map(textOf)).toEqual(["Body b"]);

  // Folded, the card is its header line.
  await act(async () =>
    buttons(card)
      .find((node) => node.props["aria-label"] === "Fold proposed items")!
      .props.onClick(),
  );
  expect(rowsOf(card)).toHaveLength(0);
});

it("disables Create with unsaved edits and creates only the selected rows without an item", async () => {
  mocks.proposal = proposal([
    entry("a", { outcome: createdOutcome("PLAT-2") }),
    entry("b"),
    entry("c", { selected: false }),
  ]);
  const card = await render();
  expect(button(card, "Create 1").props.disabled).toBe(false);

  // A title edit leaves row 2 selected and without an item, so only the unsaved edit holds Create.
  await act(async () => button(card, "Title b").props.onClick());
  const [titleB] = rowsOf(card)[1]!.findAll(
    (node) => node.type === "input" && node.props.value === "Title b",
  );
  await act(async () => titleB!.props.onChange({ target: { value: "Renamed b" } }));
  expect(button(card, "Create 1").props.disabled).toBe(true);
  expect(button(card, "Save").props.disabled).toBe(false);
  await act(async () => titleB!.props.onChange({ target: { value: "Title b" } }));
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

it("links a created row to its item and shows a failed row's message", async () => {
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
  // A created row has no checkbox, a failed one stays selected for another try.
  expect(rows[0]!.findAll((node) => node.type === "input")).toHaveLength(0);
  expect(rows[1]!.findAll((node) => node.type === "input")[0]!.props.checked).toBe(true);
  expect(textOf(rows[1]!)).toContain("Jira refused: no such type.");
  expect(textOf(rows[2]!)).toContain("Not tried: item 2 was not created.");

  await act(async () => button(card, "PLAT-2").props.onClick());
  expect(mocks.navigate).toHaveBeenCalledWith(
    workItemLinkTarget({
      environmentId: ENVIRONMENT,
      projectId: ProjectId.make("project-1"),
      ref: { sourceId: SOURCE, itemId: WorkItemId.make("PLAT-2") },
    }),
  );
});

it("shows a read-only connection the list without editors or buttons", async () => {
  mocks.writable = false;
  mocks.proposal = proposal([entry("a", { type: "Story" }), entry("b")]);
  const card = await render();
  expect(rowsOf(card)).toHaveLength(2);
  await act(async () => button(card, "Title a").props.onClick());
  expect(card.root.findAll((node) => node.type === "input" || node.type === "textarea")).toEqual(
    [],
  );
  const labels = buttons(card).map(textOf);
  for (const text of ["Create 2", "Save", "Ask for changes", "Close"]) {
    expect(labels).not.toContain(text);
  }
});

it("edits a row in place and saves the draft against its revision", async () => {
  mocks.proposal = proposal([entry("a"), entry("b")]);
  const card = await render();
  await act(async () => button(card, "Title b").props.onClick());
  const [title] = rowsOf(card)[1]!.findAll(
    (node) => node.type === "input" && node.props.value === "Title b",
  );
  await act(async () => title!.props.onChange({ target: { value: "Renamed b" } }));
  await act(async () =>
    buttons(card)
      .find((node) => node.props["aria-label"] === "Move item 2 up")!
      .props.onClick(),
  );
  mocks.commands.save.mockResolvedValue({
    _tag: "Success",
    value: {
      proposal: proposal([entry("b", { title: "Renamed b" }), entry("a")], { revision: 3 }),
      stale: false,
    },
  });
  await act(async () => button(card, "Save").props.onClick());
  expect(mocks.commands.save).toHaveBeenCalledWith({
    environmentId: ENVIRONMENT,
    input: {
      proposalId: "p1",
      expectedRevision: 2,
      entries: [
        { id: "b", title: "Renamed b", body: "Body b", after: [], selected: true },
        { id: "a", title: "Title a", body: "Body a", after: [], selected: true },
      ],
    },
  });
  expect(button(card, "Create 2").props.disabled).toBe(false);
});
