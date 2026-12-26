/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  type WorkProposal,
  type WorkProposalEntry,
  WorkProposalEntryId,
  WorkProposalId,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  navigate: vi.fn(),
  goBack: vi.fn(),
  alert: vi.fn(),
  save: vi.fn(),
  create: vi.fn(),
  close: vi.fn(),
  send: vi.fn(),
  writable: true,
  proposal: null as unknown,
  thread: null as unknown,
  savedPrompts: [] as ReadonlyArray<{ id: string; name: string; prompt: string }>,
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    accessibilityLabel,
    accessibilityState,
    disabled,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel: string;
    accessibilityState?: { checked?: boolean };
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      aria-label={accessibilityLabel}
      aria-checked={accessibilityState?.checked}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
  Alert: { alert: world.alert },
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: world.navigate, goBack: world.goBack }),
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onInput={(event) => onChangeText(event.currentTarget.value)}
      readOnly
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button aria-label={label} disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/ErrorBanner", () => ({
  ErrorBanner: ({ message }: { message: string }) => <p role="alert">{message}</p>,
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p role="status">{message}</p>,
}));
vi.mock("../../features/files/FileMarkdownPreview", () => ({
  useMarkdownPreviewStyles: () => ({ nativeTextStyle: {} }),
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("../../native/SelectableMarkdownText", () => ({
  SelectableMarkdownText: ({ markdown }: { markdown: string }) => <article>{markdown}</article>,
}));
vi.mock("@t3tools/shared/projectSettings", () => ({
  resolveProjectSettings: (settings: object) => ({ settings }),
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "message-a" }));
vi.mock("../../state/entities", () => ({
  useThreadShell: () => world.thread,
  useProject: () => ({ id: "project-a" }),
  useServerConfigs: () =>
    new Map([[environmentId, { settings: { savedPrompts: world.savedPrompts } }]]),
}));
vi.mock("../../state/threads", () => ({ threadEnvironment: { startTurn: "send" } }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { proposal: world.proposal }, error: null }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: "save" | "create" | "close" | "send") => world[command],
}));
vi.mock("./shared", () => ({
  Field: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Rows: ({ children }: { children?: ReactNode }) => <ol>{children}</ol>,
  WorkSheet: ({
    title,
    footer,
    children,
  }: {
    title: string;
    footer?: ReactNode;
    children?: ReactNode;
  }) => (
    <div>
      <h1>{title}</h1>
      {children}
      <footer>{footer}</footer>
    </div>
  ),
}));
vi.mock("./state", () => ({
  useWorkWritable: () => world.writable,
  workCommands: { saveProposal: "save", createProposalItems: "create", closeProposal: "close" },
  workEnvironment: { proposal: (request: object) => request },
}));

import { WorkProposalSheet } from "./WorkProposalSheet";

const environmentId = EnvironmentId.make("env-a");
const threadId = ThreadId.make("thread-a");
const projectId = ProjectId.make("project-a");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const entryId = (id: string) => WorkProposalEntryId.make(id);
const created = (key: string) =>
  ({
    type: "created",
    ref: { sourceId, itemId: WorkItemId.make(key) },
    key,
    url: null,
  }) as const;

const entry = (id: string, fields: Partial<WorkProposalEntry> = {}): WorkProposalEntry => ({
  id: entryId(id),
  title: `Title ${id}`,
  body: `Body of ${id}`,
  after: [],
  selected: true,
  ...fields,
});

const proposalOf = (
  entries: ReadonlyArray<WorkProposalEntry>,
  fields: Partial<WorkProposal> = {},
): WorkProposal => ({
  id: WorkProposalId.make("proposal-a"),
  threadId,
  projectId,
  sourceId,
  revision: 1,
  state: "open",
  entries,
  createdAt: "2026-12-07T00:00:00.000Z",
  updatedAt: "2026-12-07T00:00:00.000Z",
  ...fields,
});

const proposed = proposalOf([
  entry("a", { type: "Story" }),
  entry("b", { after: [entryId("a")] }),
  entry("c", { outcome: created("PROJ-3") }),
]);

const success = (proposal: WorkProposal, stale = false) => ({
  _tag: "Success",
  value: { proposal, stale },
});

const modelSelection = { instanceId: "replay", model: "replay-1" };
const idleThread = {
  id: threadId,
  runtime: null,
  modelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
};

let root: Root;
let container: HTMLElement;

const render = () =>
  act(() =>
    root.render(
      <WorkProposalSheet
        {...({ route: { params: { environmentId, threadId } } } as Parameters<
          typeof WorkProposalSheet
        >[0])}
      />,
    ),
  );
const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label='${label}']`);
const checkboxes = () =>
  [...container.querySelectorAll<HTMLButtonElement>("button[aria-label^='Create item']")].map(
    (box) => [box.getAttribute("aria-label"), box.getAttribute("aria-checked")],
  );
const press = (target: HTMLButtonElement | null) =>
  act(async () => {
    target!.click();
  });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  world.writable = true;
  world.proposal = proposed;
  world.thread = idleThread;
  world.savedPrompts = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the proposed items sheet", () => {
  it("lists the entries in order with selection, type and dependencies", () => {
    render();
    expect(container.querySelector("h1")?.textContent).toBe("Proposed items · 3");
    const rows = [...container.querySelectorAll("ol > *")].map((row) => row.textContent);
    expect(rows).toEqual(["1.Title aStory", "2.Title bafter 1", "3.Title cPROJ-3"]);
    expect(checkboxes()).toEqual([
      ["Create item 1", "true"],
      ["Create item 2", "true"],
    ]);
    expect(button("Create 2")?.disabled).toBe(false);
  });

  it("shows an entry's estimate beside its type, and nothing extra without one", () => {
    world.proposal = proposalOf([
      entry("a", { type: "Story", estimate: "1d 4h" }),
      entry("b", { estimate: "2h", after: [entryId("a")] }),
      entry("c", { estimate: "3d", outcome: created("PROJ-3") }),
      entry("d"),
    ]);
    render();
    const rows = [...container.querySelectorAll("ol > *")].map((row) => row.textContent);
    expect(rows).toEqual([
      "1.Title aStory · 1d 4h",
      "2.Title b2h · after 1",
      "3.Title cPROJ-33d",
      "4.Title d",
    ]);
  });

  it("saves the ticks, then creates only the selected entries without an item", async () => {
    render();
    await press(button("Create item 2"));
    expect(checkboxes()[1]).toEqual(["Create item 2", "false"]);
    const saved = proposalOf(
      proposed.entries.map((each) => (each.id === "b" ? { ...each, selected: false } : each)),
      { revision: 2 },
    );
    world.save.mockResolvedValue(success(saved));
    world.create.mockResolvedValue(
      success(
        proposalOf(
          saved.entries.map((each) =>
            each.id === "a" ? { ...each, outcome: created("PROJ-1") } : each,
          ),
          { revision: 3 },
        ),
      ),
    );

    await press(button("Create 1"));

    expect(world.save).toHaveBeenCalledTimes(1);
    const input = world.save.mock.lastCall?.[0].input;
    expect(
      input.entries.map((each: WorkProposalEntry) => [each.id, each.selected, each.title]),
    ).toEqual([
      ["a", true, "Title a"],
      ["b", false, "Title b"],
      ["c", true, "Title c"],
    ]);
    expect(input.expectedRevision).toBe(1);
    expect(world.create).toHaveBeenCalledWith({
      environmentId,
      input: { proposalId: "proposal-a", expectedRevision: 2 },
    });
    expect(button("Open PROJ-1")).not.toBeNull();
  });

  it("creates at once when nothing changed", async () => {
    world.create.mockResolvedValue(success(proposed));
    render();
    await press(button("Create 2"));
    expect(world.save).not.toHaveBeenCalled();
    expect(world.create).toHaveBeenCalledWith({
      environmentId,
      input: { proposalId: "proposal-a", expectedRevision: 1 },
    });
  });

  it("opens a created entry's item", async () => {
    render();
    await press(button("Open PROJ-3"));
    expect(world.goBack).toHaveBeenCalled();
    expect(world.navigate).toHaveBeenCalledWith("WorkItem", {
      environmentId,
      projectId,
      sourceId,
      itemId: "PROJ-3",
    });
  });

  it("shows the message of an entry whose create failed", async () => {
    world.create.mockResolvedValue(
      success(
        proposalOf(
          proposed.entries.map((each) =>
            each.id === "a"
              ? { ...each, outcome: { type: "failed", message: "Story is not a type here." } }
              : each.id === "b"
                ? { ...each, outcome: { type: "failed", message: "Blocked by item 1." } }
                : each,
          ),
          { revision: 2 },
        ),
      ),
    );
    render();
    await press(button("Create 2"));
    expect(container.querySelector("ol")?.textContent).toContain("Story is not a type here.");
    expect(container.querySelector("ol")?.textContent).toContain(
      "Not tried: item 1 was not created.",
    );
  });

  it("offers no Create, ticks or edits to a read-only connection", async () => {
    world.writable = false;
    render();
    expect(button("Create 2")).toBeNull();
    expect(button("Close")).toBeNull();
    expect(checkboxes()).toEqual([]);
    await press(button("Open item 1: Title a"));
    expect(container.querySelector("article")?.textContent).toBe("Body of a");
    expect(button("Edit")).toBeNull();
  });

  it("opens an entry's body and saves an edited title", async () => {
    world.save.mockResolvedValue(
      success(
        proposalOf(
          proposed.entries.map((each) => (each.id === "a" ? { ...each, title: "Renamed" } : each)),
          { revision: 2 },
        ),
      ),
    );
    render();
    await press(button("Open item 1: Title a"));
    expect(container.querySelector("article")?.textContent).toBe("Body of a");
    await press(button("Edit"));
    const title = container.querySelector<HTMLInputElement>("input[aria-label='Title']")!;
    await act(async () => {
      title.value = "Renamed";
      title.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press(button("Save"));
    expect(world.save.mock.lastCall?.[0].input.entries[0]).toMatchObject({
      id: "a",
      title: "Renamed",
      body: "Body of a",
    });
    await press(button("All proposed items"));
    expect(container.querySelector("ol")?.textContent).toContain("Renamed");
  });

  it("offers to keep the ticks or take the list that changed underneath", async () => {
    world.save.mockResolvedValue(
      success(proposalOf([entry("a"), entry("d")], { revision: 4 }), true),
    );
    render();
    await press(button("Create item 1"));
    await press(button("Create 1"));
    expect(world.create).not.toHaveBeenCalled();
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "The proposed items changed while you were editing them.",
    );
    expect(button("Create 1")?.disabled).toBe(true);
    await press(button("Take the new list"));
    expect([...container.querySelectorAll("ol > *")].map((row) => row.textContent)).toEqual([
      "1.Title a",
      "2.Title d",
    ]);
    expect(button("Create 2")?.disabled).toBe(false);
  });

  it("asks before closing a list with selected entries without an item", async () => {
    world.close.mockResolvedValue({ _tag: "Success", value: {} });
    render();
    await press(button("Close"));
    expect(world.close).not.toHaveBeenCalled();
    const choices = world.alert.mock.lastCall?.[2] as ReadonlyArray<{
      text: string;
      onPress?: () => void;
    }>;
    expect(choices.map((choice) => choice.text)).toEqual(["Cancel", "Close list"]);
    await act(async () => choices.find((choice) => choice.text === "Close list")?.onPress?.());
    expect(world.close).toHaveBeenCalledWith({
      environmentId,
      input: { proposalId: "proposal-a" },
    });
    expect(world.goBack).toHaveBeenCalled();
  });
});

describe("asking for changes from the proposed items sheet", () => {
  const note = () =>
    container.querySelector<HTMLInputElement>("input[aria-label='Anything else to change']")!;
  const type = (text: string) =>
    act(async () => {
      note().value = text;
      note().dispatchEvent(new Event("input", { bubbles: true }));
    });
  const sent = () => world.send.mock.lastCall?.[0].input.message.text as string;

  it("sends one message with the list and the note to the thread, then closes", async () => {
    world.send.mockResolvedValue({ _tag: "Success", value: {} });
    render();
    await press(button("Create item 2"));
    await press(button("Ask for changes"));
    await type("Split item 1 in two.");
    await press(button("Send"));

    expect(world.send).toHaveBeenCalledTimes(1);
    expect(world.send.mock.lastCall?.[0]).toMatchObject({
      environmentId,
      input: {
        creationSource: "mobile",
        threadId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        message: { messageId: "message-a", role: "user", attachments: [] },
      },
    });
    expect(sent()).toContain("1. [x] Title a · type Story");
    expect(sent()).toContain("2. [ ] Title b · after 1");
    expect(sent()).toContain("3. [PROJ-3] Title c");
    expect(sent().endsWith("What to change:\n\nSplit item 1 in two.")).toBe(true);
    expect(world.save).not.toHaveBeenCalled();
    expect(world.goBack).toHaveBeenCalled();
  });

  it("keeps Send disabled until the note has some text", async () => {
    render();
    await press(button("Ask for changes"));
    expect(button("Send")?.disabled).toBe(true);
    await type("   ");
    expect(button("Send")?.disabled).toBe(true);
    await press(button("Send"));
    expect(world.send).not.toHaveBeenCalled();
    await type("Shorter titles.");
    expect(button("Send")?.disabled).toBe(false);
  });

  it("disables Send while the thread is working, saying why", async () => {
    world.thread = { ...idleThread, runtime: { status: "running" } };
    render();
    await press(button("Ask for changes"));
    await type("Shorter titles.");
    expect(button("Send")?.disabled).toBe(true);
    expect(container.textContent).toContain("The agent is working. Send once it finishes.");
  });

  it("stacks two saved prompts in the order they were turned on, then the note", async () => {
    world.send.mockResolvedValue({ _tag: "Success", value: {} });
    world.savedPrompts = [
      { id: "tests", name: "Tests", prompt: "Add a test item." },
      { id: "small", name: "Smaller", prompt: "Make the items smaller." },
      { id: "unused", name: "Unused", prompt: "Not picked." },
    ];
    render();
    await press(button("Ask for changes"));
    await press(button("Smaller"));
    await press(button("Tests"));
    await type("And drop item 2.");
    await press(button("Send"));
    expect(
      sent().endsWith(
        "What to change:\n\nMake the items smaller.\n\nAdd a test item.\n\nAnd drop item 2.",
      ),
    ).toBe(true);
    expect(sent()).not.toContain("Not picked.");
  });

  it("offers no Ask for changes to a read-only connection", () => {
    world.writable = false;
    render();
    expect(button("Ask for changes")).toBeNull();
  });
});
