/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  canCreate: true,
  versions: null as unknown,
  items: [] as Array<{ ref: { itemId: string }; key: string; title: string; status: string }>,
  item: null as unknown,
  commands: {} as Record<string, ReturnType<typeof vi.fn>>,
  // Set when the item is not read: what its read answers instead.
  unread: null as { error: string | null; isPending: boolean } | null,
  refresh: vi.fn(),
}));
const { Button } = vi.hoisted(() => ({
  Button: ({
    accessibilityLabel,
    label,
    disabled,
    loading,
    onPress,
  }: {
    accessibilityLabel?: string;
    label?: string;
    disabled?: boolean;
    loading?: boolean;
    onPress?: () => void;
  }) => (
    <button
      aria-label={accessibilityLabel ?? label}
      disabled={Boolean(disabled || loading)}
      onClick={onPress}
    />
  ),
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
// Leaving the sheet, by Cancel, a swipe or Back, is a removal the screen's guard sees first.
const nav = vi.hoisted(() => ({
  guard: null as { prevent: boolean; onPrevent: (event: unknown) => void } | null,
  removed: vi.fn(),
  alert: vi.fn(),
}));
const leaveSheet = () =>
  act(() => {
    const action = { type: "GO_BACK" };
    if (nav.guard?.prevent) nav.guard.onPrevent({ data: { action } });
    else nav.removed(action);
  });
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack: leaveSheet, dispatch: nav.removed }),
  usePreventRemove: (prevent: boolean, onPrevent: (event: unknown) => void) => {
    nav.guard = { prevent, onPrevent };
  },
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: nav.alert }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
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
      onChange={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({ Button }));
vi.mock("../../components/ui/Chip", () => ({ Chip: Button }));
vi.mock("../../components/ui/ErrorBanner", () => ({
  ErrorBanner: ({ message }: { message: string }) => <p role="alert">{message}</p>,
}));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: Button }));
vi.mock("../../components/ui/ListChoiceRow", () => ({ ListChoiceRow: Button }));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../../components/ui/Notice", () => ({ Notice: () => null }));
vi.mock("../../state/queries", () => ({ useDebouncedValue: (value: string) => value }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) =>
    typeof query === "object" && query !== null && "search" in query
      ? {
          data: {
            items: world.items.filter((found) =>
              `${found.key} ${found.title}`
                .toLowerCase()
                .includes(String((query as { search: string }).search).toLowerCase()),
            ),
          },
          error: null,
        }
      : { data: world.versions, error: null },
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) => (world.commands[command] ??= vi.fn()),
}));
vi.mock("./shared", () => ({
  Field: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Rows: ({ children }: { children?: ReactNode }) => <>{children}</>,
  WorkSheet: ({ children, footer }: { children?: ReactNode; footer?: ReactNode }) => (
    <div>
      {children}
      {footer}
    </div>
  ),
}));
vi.mock("./state", () => ({
  useWorkItem: () =>
    world.unread === null
      ? {
          item: world.item ?? item,
          query: { error: null, isPending: false, refresh: world.refresh },
        }
      : { item: null, query: { ...world.unread, refresh: world.refresh } },
  useWorkWritable: () => world.canCreate,
  workCommands: { updateItem: "updateItem", createVersion: "createVersion" },
  workEnvironment: {
    versions: () => "versions",
    people: () => "people",
    list: ({ input }: { input: { search?: string } }) => ({ search: input.search ?? "" }),
  },
}));
vi.mock("./WorkStatusMark", () => ({
  WorkStatusMark: () => null,
  useWorkStatusWorkflows: () => new Map(),
}));
vi.mock("./WorkTimeSheet", () => ({ WorkTimeSheet: () => null }));

import { WorkEditSheet } from "./WorkEditSheet";

const params = {
  environmentId: EnvironmentId.make("env-a"),
  projectId: ProjectId.make("project-a"),
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("10001"),
};
const ref = { sourceId: params.sourceId, itemId: params.itemId };
const item = { ref, key: "PROJ-1", revision: "r1", fixVersions: ["1.2"] };
const version = (id: string, name: string, released = false) => ({
  id,
  name,
  releaseDate: null,
  released,
  archived: false,
});

let root: Root;
let container: HTMLElement;

const render = (field = "fixVersions") =>
  act(() =>
    root.render(
      <WorkEditSheet
        {...({ route: { params: { ...params, field } } } as Parameters<typeof WorkEditSheet>[0])}
      />,
    ),
  );
const byLabel = (label: string) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const press = (label: string) =>
  act(async () => {
    byLabel(label)!.click();
  });
const type = (value: string, label = "Find a version") =>
  act(() => {
    const input = byLabel(label) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  world.canCreate = true;
  world.item = null;
  world.unread = null;
  nav.guard = null;
  world.items = [];
  world.versions = {
    versions: [version("1", "1.2"), version("2", "1.3"), version("0", "1.0", true)],
  };
  world.commands = {
    updateItem: vi.fn().mockResolvedValue({ _tag: "Success", value: {} }),
    createVersion: vi.fn().mockResolvedValue({ _tag: "Success", value: version("9", "2.0") }),
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the Fix versions sheet", () => {
  it("offers the unreleased versions the item lacks and adds one", async () => {
    render();

    expect(byLabel("1.3")).not.toBeNull();
    expect(byLabel("1.0")).toBeNull();
    await press("1.3");
    expect(world.commands.updateItem).toHaveBeenCalledWith({
      environmentId: params.environmentId,
      input: { ref, fixVersions: { add: ["1.3"], remove: [] } },
    });
  });

  it("removes a version the item has", async () => {
    render();
    await press("Remove fix version 1.2");

    expect(world.commands.updateItem).toHaveBeenCalledWith({
      environmentId: params.environmentId,
      input: { ref, fixVersions: { add: [], remove: ["1.2"] } },
    });
  });

  it("creates the typed version when none has its name, then adds it", async () => {
    render();
    await type("2.0");
    await press("Create 2.0");

    expect(world.commands.createVersion).toHaveBeenCalledWith({
      environmentId: params.environmentId,
      input: { sourceId: params.sourceId, name: "2.0" },
    });
    expect(world.commands.updateItem).toHaveBeenCalledWith({
      environmentId: params.environmentId,
      input: { ref, fixVersions: { add: ["2.0"], remove: [] } },
    });
  });

  it("offers no Create without the grant, or before the versions are read", async () => {
    world.canCreate = false;
    render();
    await type("2.0");
    expect(byLabel("Create 2.0")).toBeNull();

    world.canCreate = true;
    world.versions = null;
    render();
    expect(byLabel("Create 2.0")).toBeNull();
  });
});

describe("the Blocked by sheet", () => {
  const blocker = WorkItemId.make("10002");
  const other = WorkItemId.make("10003");
  const found = (itemId: string, key: string, title: string) => ({
    ref: { sourceId: params.sourceId, itemId },
    key,
    title,
    status: "todo",
  });
  beforeEach(() => {
    world.item = {
      ...item,
      parent: null,
      blockedBy: [blocker, other],
      related: [
        { itemId: blocker, key: "PROJ-2", status: "todo" },
        { itemId: other, key: "PROJ-3", status: "todo" },
      ],
    };
    world.commands.updateItem = vi.fn().mockResolvedValue({
      _tag: "Success",
      value: { ...item, revision: "r2", parent: null, blockedBy: [] },
    });
    world.items = [
      found("10001", "PROJ-1", "Ship"),
      found("10002", "PROJ-2", "Old blocker"),
      found("10004", "PROJ-4", "Write docs"),
      found("10005", "PROJ-5", "Fix login"),
    ];
  });

  it("finds an item by part of its title and adds it to the blockers kept", async () => {
    render("blockedBy");
    // Neither the item itself nor a present blocker is offered.
    expect(byLabel("Ship")).toBeNull();
    expect(byLabel("Old blocker")).toBeNull();
    await type("docs", "Find an item by key or title");
    expect(byLabel("Fix login")).toBeNull();
    await press("Write docs");

    expect(world.commands.updateItem).toHaveBeenCalledWith({
      environmentId: params.environmentId,
      input: { ref, blockedBy: [blocker, other, "10004"], expectedRevision: "r1" },
    });
  });

  it("removes one of two blockers, writing the other alone", async () => {
    render("blockedBy");
    expect(container.querySelector("input[placeholder*=comma]")).toBeNull();
    await press("Remove blocker PROJ-2");

    expect(world.commands.updateItem).toHaveBeenCalledTimes(1);
    expect(world.commands.updateItem).toHaveBeenCalledWith({
      environmentId: params.environmentId,
      input: { ref, blockedBy: [other], expectedRevision: "r1" },
    });
  });

  it("replaces the parent with the one picked", async () => {
    world.item = { ...(world.item as object), parent: blocker, blockedBy: [] };
    render("parent");
    expect(byLabel("Old blocker")).toBeNull();
    await press("Fix login");

    expect(world.commands.updateItem).toHaveBeenCalledWith({
      environmentId: params.environmentId,
      input: { ref, parent: "10005", expectedRevision: "r1" },
    });
  });
});

describe("the title and description sheets", () => {
  const alertButton = (text: string) =>
    (nav.alert.mock.lastCall![2] as Array<{ text: string; onPress?: () => void }>).find(
      (button) => button.text === text,
    )!;

  beforeEach(() => {
    world.item = { ...item, title: "Ship", body: "Old plan" };
  });

  it("asks before closing a changed description, and keeps editing or discards", async () => {
    render("body");
    await type("New plan", "Description");

    await leaveSheet();
    expect(nav.alert).toHaveBeenCalledTimes(1);
    expect(nav.alert.mock.lastCall![0]).toBe("Discard your edit?");
    expect(nav.removed).not.toHaveBeenCalled();

    // Keep editing leaves the sheet and its text as they were.
    expect(alertButton("Keep editing").onPress).toBeUndefined();
    expect((byLabel("Description") as HTMLInputElement).value).toBe("New plan");

    act(() => alertButton("Discard edit").onPress!());
    expect(nav.removed).toHaveBeenCalledWith({ type: "GO_BACK" });
  });

  it("asks before closing a changed title", async () => {
    render("title");
    await type("Ship it", "Title");
    await leaveSheet();
    expect(nav.alert).toHaveBeenCalledTimes(1);
    expect(nav.removed).not.toHaveBeenCalled();
  });

  it("closes an unchanged sheet at once", async () => {
    render("body");
    await type("New plan", "Description");
    await type("Old plan", "Description");
    await leaveSheet();
    expect(nav.alert).not.toHaveBeenCalled();
    expect(nav.removed).toHaveBeenCalledTimes(1);
  });

  it("closes without asking once the edit is saved", async () => {
    render("body");
    await type("New plan", "Description");
    await press("Save");
    expect(world.commands.updateItem).toHaveBeenCalledWith({
      environmentId: params.environmentId,
      input: { ref, body: "New plan", expectedRevision: "r1" },
    });
    expect(nav.alert).not.toHaveBeenCalled();
    expect(nav.removed).toHaveBeenCalledTimes(1);
  });
});

describe("a sheet whose item is not read", () => {
  it("offers Try again under the error when the read failed, and reads again", async () => {
    world.unread = { error: "Connection lost", isPending: false };
    render("title");

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn't load this item: Connection lost",
    );
    expect(byLabel("Try again")).not.toBeNull();
    await press("Try again");
    expect(world.refresh).toHaveBeenCalledTimes(1);
  });

  it("starts no second read while one runs, and keeps the error", async () => {
    world.unread = { error: "Connection lost", isPending: true };
    render("title");

    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(byLabel("Try again")?.hasAttribute("disabled")).toBe(true);
    await press("Try again");
    expect(world.refresh).not.toHaveBeenCalled();
  });

  it("shows no Try again while the item loads for the first time", () => {
    world.unread = { error: null, isPending: true };
    render("title");

    expect(byLabel("Try again")).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows the field it was opened for once the read succeeds", () => {
    world.unread = { error: "Connection lost", isPending: false };
    render("title");
    world.unread = null;
    world.item = { ...item, title: "Ship", body: "" };
    render("title");

    expect(byLabel("Try again")).toBeNull();
    expect((byLabel("Title") as HTMLInputElement).value).toBe("Ship");
  });
});
