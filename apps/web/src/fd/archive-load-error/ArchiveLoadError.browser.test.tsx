import appCss from "~/index.css?inline";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { ArchivedThreadsPanel } from "../../components/settings/ArchivedThreadsPanel";
import { render } from "../../../test/render";

const world = vi.hoisted(() => ({
  state: {
    snapshots: [] as ReadonlyArray<unknown>,
    error: null as string | null,
    isLoading: false,
  },
  refresh: vi.fn(),
  unarchiveThread: vi.fn(),
  operableEnvironments: new Set<string>(["env-a", "env-b"]) as ReadonlySet<string>,
}));

vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useEnvironmentsWithScope: () => world.operableEnvironments,
}));

vi.mock("../../lib/archivedThreadsState", () => ({
  useArchivedThreadSnapshots: () => ({ ...world.state, refresh: world.refresh }),
}));
vi.mock("../../components/settings/SettingsScopeContext", () => ({
  useSettingsScope: () => ({
    scope: { kind: "environment", members: [], environmentIds: ["env-a", "env-b"] },
    groups: [],
    environments: [],
  }),
  // The page's scope sentence is not under test here.
  useOptionalSettingsScope: () => null,
}));
vi.mock("../../hooks/useThreadActions", () => ({
  useThreadActions: () => ({
    unarchiveThread: world.unarchiveThread,
    confirmAndDeleteThread: vi.fn(),
  }),
}));
vi.mock("@t3tools/client-runtime/state/shell", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  presentThreadShell: (environmentId: string, thread: object) => ({ ...thread, environmentId }),
}));
vi.mock("../../components/ProjectFavicon", () => ({ ProjectFavicon: () => null }));

const loadedSnapshot = {
  environmentId: "env-a",
  snapshot: {
    projects: [{ id: "project-a", title: "Alpha", workspaceRoot: "/work/alpha" }],
    threads: [
      {
        id: "thread-a",
        projectId: "project-a",
        title: "Fix the login form",
        archivedAt: "2026-12-10T00:00:00.000Z",
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    ],
  },
};

const style = document.createElement("style");
style.textContent = appCss;
document.head.append(style);

function given(state: typeof world.state) {
  world.state = state;
  world.operableEnvironments = new Set(["env-a", "env-b"]);
  world.refresh.mockReset();
  world.unarchiveThread.mockReset();
}

it("lists the threads that loaded under a line saying one archive did not, with Try again", async () => {
  given({
    snapshots: [loadedSnapshot],
    error: "Failed to load archived threads.",
    isLoading: false,
  });
  await using _screen = await render(<ArchivedThreadsPanel />);

  await expect.element(page.getByText("Fix the login form")).toBeVisible();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Could not load every archive · Failed to load archived threads.");
  await page.getByRole("button", { name: "Try again" }).click();
  expect(world.refresh).toHaveBeenCalledTimes(1);
});

it("keeps unarchiving a loaded thread working while another archive failed", async () => {
  given({
    snapshots: [loadedSnapshot],
    error: "Failed to load archived threads.",
    isLoading: false,
  });
  world.unarchiveThread.mockResolvedValue(AsyncResult.success(undefined));
  await using _screen = await render(<ArchivedThreadsPanel />);

  await page.getByRole("button", { name: "Unarchive Fix the login form" }).click();
  await vi.waitFor(() => expect(world.refresh).toHaveBeenCalledTimes(1));
  expect(world.unarchiveThread).toHaveBeenCalledWith({
    environmentId: "env-a",
    threadId: "thread-a",
  });
});

it("disables Try again while the archive loads again", async () => {
  given({
    snapshots: [loadedSnapshot],
    error: "Failed to load archived threads.",
    isLoading: true,
  });
  await using _screen = await render(<ArchivedThreadsPanel />);

  await expect.element(page.getByRole("button", { name: "Try again" })).toBeDisabled();
});

it("offers Try again beside the error row when no archive loaded", async () => {
  given({ snapshots: [], error: "Failed to load archived threads.", isLoading: false });
  await using _screen = await render(<ArchivedThreadsPanel />);

  await expect.element(page.getByText("Could not load archived threads")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  expect(world.refresh).toHaveBeenCalledTimes(1);
});

it("reads as before while the first load runs", async () => {
  given({ snapshots: [], error: null, isLoading: true });
  await using _screen = await render(<ArchivedThreadsPanel />);

  await expect.element(page.getByText("Loading archived threads")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Try again" })).not.toBeInTheDocument();
});

it("shows no failure line or Try again when every archive loaded", async () => {
  given({ snapshots: [loadedSnapshot], error: null, isLoading: false });
  await using _screen = await render(<ArchivedThreadsPanel />);

  await expect.element(page.getByText("Fix the login form")).toBeVisible();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Try again" })).not.toBeInTheDocument();
});

const VIEW_ONLY_LINE = "This connection can view archived threads but cannot change them.";

it("turns off Unarchive and Delete and says why when the connection cannot change the thread's environment", async () => {
  given({ snapshots: [loadedSnapshot], error: null, isLoading: false });
  world.operableEnvironments = new Set(["env-b"]);
  await using _screen = await render(<ArchivedThreadsPanel />);

  const unarchive = page.getByRole("button", { name: "Unarchive Fix the login form" });
  await expect.element(unarchive).toBeDisabled();
  await expect
    .element(page.getByRole("button", { name: "Delete Fix the login form" }))
    .toBeDisabled();
  await expect.element(page.getByText(VIEW_ONLY_LINE)).toBeVisible();
  expect(page.getByText(VIEW_ONLY_LINE).elements()).toHaveLength(1);
  await unarchive.click({ force: true });
  expect(world.unarchiveThread).not.toHaveBeenCalled();
});

it("keeps Unarchive and Delete on and shows no view-only line when the connection can change the thread", async () => {
  given({ snapshots: [loadedSnapshot], error: null, isLoading: false });
  await using _screen = await render(<ArchivedThreadsPanel />);

  await expect
    .element(page.getByRole("button", { name: "Unarchive Fix the login form" }))
    .toBeEnabled();
  await expect
    .element(page.getByRole("button", { name: "Delete Fix the login form" }))
    .toBeEnabled();
  await expect.element(page.getByText(VIEW_ONLY_LINE)).not.toBeInTheDocument();
});
