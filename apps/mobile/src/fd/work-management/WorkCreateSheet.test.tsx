/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  create: vi.fn(),
  sources: [] as ReadonlyArray<object>,
  query: null as null | { data: null; error: string | null; isPending: boolean },
  refresh: vi.fn(),
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack: vi.fn(), navigate: vi.fn() }),
}));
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
    onChangeText: (text: string) => void;
  }) => (
    <textarea
      aria-label={accessibilityLabel}
      value={value}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    onPress,
    disabled,
    loading,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
    loading?: boolean;
  }) => <button aria-label={label} disabled={disabled || loading} onClick={onPress} />,
}));
vi.mock("../../components/ui/ErrorBanner", () => ({
  ErrorBanner: ({ message }: { message: string }) => <p role="alert">{message}</p>,
}));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button role="radio" aria-label={label} onClick={onPress} />
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "request-1" }));
vi.mock("../../state/entities", () => ({ useProject: () => ({ title: "Project" }) }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    ...(world.query ?? { data: { sources: world.sources }, error: null, isPending: false }),
    refresh: world.refresh,
  }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => world.create }));
vi.mock("./shared", () => ({
  Field: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Rows: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  WorkSheet: ({ footer, children }: { footer?: ReactNode; children?: ReactNode }) => (
    <div>
      {children}
      <footer>{footer}</footer>
    </div>
  ),
  workCommandError: () => "failed",
}));
vi.mock("./state", () => ({
  workCommands: { createItem: "create-item" },
  workEnvironment: { sources: () => "sources" },
}));

import { WorkCreateSheet } from "./WorkCreateSheet";

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const sourceOf = (sourceId: string, label: string, itemTemplate?: string) => ({
  sourceId,
  label,
  config: {
    kind: "jira",
    siteUrl: "https://acme.atlassian.net",
    projectKey: "ONE",
    email: "me@acme.test",
    ...(itemTemplate === undefined ? {} : { itemTemplate }),
  },
  capabilities: { create: true, fields: [] },
});

let root: Root;
let container: HTMLElement;

const render = () =>
  act(() =>
    root.render(
      <WorkCreateSheet
        {...({ route: { params: { environmentId, projectId } } } as Parameters<
          typeof WorkCreateSheet
        >[0])}
      />,
    ),
  );
const description = () =>
  container.querySelector<HTMLTextAreaElement>("textarea[aria-label='Description']")!;
const field = (label: string) =>
  container.querySelector<HTMLTextAreaElement>(`textarea[aria-label='${label}']`)!;
const type = (label: string, text: string) =>
  act(() => {
    const node = field(label);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(node, text);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
const press = (label: string) =>
  act(async () => {
    container.querySelector<HTMLButtonElement>(`button[aria-label='${label}']`)!.click();
  });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  world.query = null;
  world.sources = [
    sourceOf("source-a", "Board", "## Steps\n\n## Testing Notes"),
    sourceOf("source-b", "Ops", "## Requirement"),
    sourceOf("source-c", "Plain"),
  ];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("a new item's description", () => {
  it("starts as the chosen source's item template and swaps it while untouched", async () => {
    render();
    expect(description().value).toBe("## Steps\n\n## Testing Notes");
    await press("Ops");
    expect(description().value).toBe("## Requirement");
    await press("Plain");
    expect(description().value).toBe("");
  });

  it("keeps a typed description across a source switch", async () => {
    render();
    type("Description", "## Steps\nLog in with SSO");
    await press("Ops");
    expect(description().value).toBe("## Steps\nLog in with SSO");
  });

  it("creates the item with the template it shows", async () => {
    world.create.mockResolvedValue({ _tag: "Failure" });
    render();
    type("Title", "Ship SSO");
    await press("Create item");
    expect(world.create.mock.calls[0]?.[0].input.body).toBe("## Steps\n\n## Testing Notes");
  });
});

describe("sources that are not read", () => {
  const tryAgain = () =>
    container.querySelector<HTMLButtonElement>("button[aria-label='Try again']");

  it("offers Try again under the error and reads the sources again", async () => {
    world.query = { data: null, error: "offline", isPending: false };
    render();
    expect(container.querySelector("[role='alert']")?.textContent).toContain("offline");
    await press("Try again");
    expect(world.refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps the banner and starts no second read while one runs", async () => {
    world.query = { data: null, error: "offline", isPending: true };
    render();
    expect(container.querySelector("[role='alert']")).not.toBeNull();
    expect(tryAgain()?.disabled).toBe(true);
    await press("Try again");
    expect(world.refresh).not.toHaveBeenCalled();
  });

  it("shows no Try again while the sources load for the first time", () => {
    world.query = { data: null, error: null, isPending: true };
    render();
    expect(tryAgain()).toBeNull();
  });
});
