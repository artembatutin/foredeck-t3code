import appCss from "~/index.css?inline";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  BranchEntry,
  CleanupPreview,
  CleanupRemoveInput,
} from "@t3tools/contracts/fd/branch-hygiene";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const sha = (digit: string) => digit.repeat(40);
const entry = (name: string, change: Partial<BranchEntry> = {}): BranchEntry => ({
  scope: "local",
  remote: null,
  name,
  sha: sha("a"),
  ahead: 0,
  behind: 3,
  merged: true,
  unpushed: false,
  committedAt: "2026-12-01T00:00:00.000Z",
  subject: `feat: ${name}`,
  uses: [],
  keep: [],
  ...change,
});
const world = vi.hoisted(() => ({
  target: null as unknown,
  removed: [] as Array<unknown>,
  restored: [] as Array<unknown>,
  outcome: "removed" as "removed" | "kept" | "failed",
  reason: null as string | null,
  emptyPreview: false,
  previewLoad: "loaded" as "loaded" | "loading" | "failed",
}));
const entries = [
  entry("feature/done"),
  entry("feature/open", {
    merged: false,
    ahead: 2,
    unpushed: true,
    keep: ["unmerged", "unpushed"],
  }),
  entry("feature/held", {
    keep: ["checked_out"],
    uses: [{ kind: "worktree", label: "/worktrees/held", id: "/worktrees/held", active: true }],
  }),
];
const preview: CleanupPreview = {
  base: "origin/main",
  pullRequests: "known",
  remove: [
    { kind: "worktree", path: "/worktrees/done", branch: "feature/done", sha: sha("a") },
    { kind: "branch", scope: "local", remote: null, name: "feature/done", sha: sha("a") },
    { kind: "branch", scope: "remote", remote: "origin", name: "feature/done", sha: sha("a") },
  ],
  propose: [
    {
      target: { kind: "branch", scope: "local", remote: null, name: "feature/left", sha: sha("b") },
      keep: ["unmerged", "unpushed"],
      ahead: 1,
      subject: "feat: try it",
      delivery: "fd-aaaaaa",
      endedAt: "2026-12-01T00:00:00.000Z",
    },
  ],
  kept: [{ reason: "checked_out", count: 4 }],
};

vi.mock("./state", () => {
  const command = (name: string) => ({ name, permissionAtom: () => allowedAtom });
  const allowedAtom = Atom.make(true);
  const changesAtom = Atom.make(0).pipe(Atom.keepAlive);
  const deletedAtom = Atom.make<ReadonlyArray<unknown>>([]).pipe(Atom.keepAlive);
  return {
    branchHygieneEnvironment: {
      changes: () => changesAtom,
      branches: () => "branches",
      worktrees: () => "worktrees",
      preview: () => "preview",
      remove: command("remove"),
      restore: command("restore"),
      fetch: command("fetch"),
    },
    deletedBranchesAtom: () => deletedAtom,
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand:
    ({ name }: { name: string }) =>
    async ({ input }: { input: CleanupRemoveInput }) => {
      if (name === "restore") world.restored.push(input);
      if (name !== "remove") return AsyncResult.success(undefined);
      world.removed.push(input.targets);
      return AsyncResult.success({
        outcomes: input.targets.map(({ target }) => ({
          target,
          outcome: world.outcome,
          reason: world.reason,
        })),
      });
    },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) => ({
    data:
      query === "branches"
        ? {
            base: "origin/main",
            remotes: [
              { name: "origin", branchCount: 3, deletable: true },
              { name: "upstream", branchCount: 6823, deletable: false },
            ],
            localCount: 3,
            total: 3,
            mergedCount: 2,
            entries,
            nextOffset: null,
            pullRequests: "known",
          }
        : query === "preview" && world.previewLoad === "loaded"
          ? world.emptyPreview
            ? { ...preview, remove: [], propose: [] }
            : preview
          : null,
    error: query === "preview" && world.previewLoad === "failed" ? "git is not reachable" : null,
    refresh: () => undefined,
  }),
}));
vi.mock("../../state/entities", () => ({
  useServerConfigs: () =>
    new Map([["env-a", { environment: { capabilities: { branchHygiene: true } } }]]),
}));
vi.mock("../../components/settings/SettingsScopeContext", () => ({
  useOptionalSettingsScope: () => ({ target: world.target, targets: [world.target] }),
}));
vi.mock("../../components/settings/settingsLayout", () => ({
  SettingsSection: ({
    title,
    headerAction,
    children,
  }: {
    title: string;
    headerAction?: ReactNode;
    children: ReactNode;
  }) => (
    <section aria-label={title}>
      {headerAction}
      {children}
    </section>
  ),
  SettingsRow: ({ description }: { description: string }) => <p>{description}</p>,
}));

import { BranchHygieneSection } from "./BranchHygieneSection";

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

const freshWorld = () => {
  world.target = {
    environmentId: EnvironmentId.make("env-a"),
    projectId: ProjectId.make("project-a"),
    label: "This machine",
  };
  world.removed.length = 0;
  world.restored.length = 0;
  world.outcome = "removed";
  world.reason = null;
  world.emptyPreview = false;
  world.previewLoad = "loaded";
};

const deleteDone = async () => {
  await page.getByRole("button", { name: "Delete feature/done" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect.poll(() => world.removed.length).toBe(1);
};

it("shows the dry run and deletes only what is confirmed, proposals left out until checked", async () => {
  freshWorld();
  using _styles = appStyles();
  await using _screen = await render(<BranchHygieneSection />);
  await page.getByRole("button", { name: "Clean up merged…" }).click();
  await expect
    .element(page.getByText("Merged but kept: checked out in a worktree (4)."))
    .toBeVisible();
  expect(world.removed).toEqual([]);

  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("checkbox", { name: "feature/left" })).not.toBeChecked();
  await dialog.getByRole("checkbox", { name: "/worktrees/done" }).click();
  await dialog.getByRole("button", { name: "Delete 2" }).click();
  await expect.element(dialog.getByText("Deleted 2 of 2.")).toBeVisible();
  expect(world.removed).toEqual([
    [
      { target: preview.remove[1], confirmed: [] },
      { target: preview.remove[2], confirmed: [] },
    ],
  ]);
});

it("offers only Close when the dry run has nothing to delete or check", async () => {
  freshWorld();
  world.emptyPreview = true;
  using _styles = appStyles();
  await using _screen = await render(<BranchHygieneSection />);
  await page.getByRole("button", { name: "Clean up merged…" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText(/Nothing merged into/)).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: "Keep everything" }))
    .not.toBeInTheDocument();
  await expect.element(dialog.getByRole("button", { name: "Delete 0" })).not.toBeInTheDocument();
  // The header's icon button is also named Close; only the footer's says it.
  const close = dialog.getByRole("button").filter({ hasText: /^Close$/ });
  await expect.element(close).toBeVisible();
  await close.click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(world.removed).toEqual([]);
});

it("offers only Close while the dry run is still loading", async () => {
  freshWorld();
  world.previewLoad = "loading";
  using _styles = appStyles();
  await using _screen = await render(<BranchHygieneSection />);
  await page.getByRole("button", { name: "Clean up merged…" }).click();
  const dialog = page.getByRole("dialog");
  await expect
    .element(dialog.getByLabelText("Finding merged branches and worktrees"))
    .toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: "Keep everything" }))
    .not.toBeInTheDocument();
  await expect.element(dialog.getByRole("button", { name: "Delete 0" })).not.toBeInTheDocument();
  const close = dialog.getByRole("button").filter({ hasText: /^Close$/ });
  await expect.element(close).toBeVisible();
  await close.click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(world.removed).toEqual([]);
});

it("offers only Close beside Retry when the dry run failed to load", async () => {
  freshWorld();
  world.previewLoad = "failed";
  using _styles = appStyles();
  await using _screen = await render(<BranchHygieneSection />);
  await page.getByRole("button", { name: "Clean up merged…" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("git is not reachable")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: "Keep everything" }))
    .not.toBeInTheDocument();
  await expect.element(dialog.getByRole("button", { name: "Delete 0" })).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("button").filter({ hasText: /^Close$/ })).toBeVisible();
});

it("states what deleting an unmerged branch may lose, and offers it back", async () => {
  freshWorld();
  using _styles = appStyles();
  await using _screen = await render(<BranchHygieneSection />);
  await expect.element(page.getByText("Stays: checked out in a worktree")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Delete feature/held" }))
    .not.toBeInTheDocument();

  await page.getByRole("button", { name: "Delete feature/open" }).click();
  await expect
    .element(page.getByText("Check first: not merged, has commits no remote has."))
    .toBeVisible();
  expect(world.removed).toEqual([]);
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Restore feature/open" }).click();
  expect(world.removed).toEqual([
    [expect.objectContaining({ confirmed: ["unmerged", "unpushed"] })],
  ]);
  expect(world.restored).toEqual([
    expect.objectContaining({ name: "feature/open", sha: sha("a"), scope: "local", remote: null }),
  ]);
});

it("asks for a project before it reads anything", async () => {
  freshWorld();
  world.target = { environmentId: EnvironmentId.make("env-a"), projectId: null, label: "" };
  using _styles = appStyles();
  await using _screen = await render(<BranchHygieneSection />);
  await expect.element(page.getByText(/Pick a project at the top/)).toBeVisible();
  await expect.element(page.getByRole("button")).not.toBeInTheDocument();
});

it("says why one Delete kept its branch", async () => {
  freshWorld();
  world.outcome = "kept";
  world.reason = "moved";
  using _styles = appStyles();
  await using _screen = await render(<BranchHygieneSection />);
  await deleteDone();
  await expect
    .element(page.getByText("feature/done kept: it changed since this was read"))
    .toBeVisible();

  await page.getByRole("button", { name: "Fetch and prune" }).click();
  await expect.element(page.getByText(/kept: it changed/)).not.toBeInTheDocument();
});

it("says one Delete could not delete its branch", async () => {
  freshWorld();
  world.outcome = "failed";
  using _styles = appStyles();
  await using _screen = await render(<BranchHygieneSection />);
  await deleteDone();
  await expect.element(page.getByText("feature/done could not be deleted")).toBeVisible();
});

it("says nothing more when one Delete removes its branch", async () => {
  freshWorld();
  using _styles = appStyles();
  await using _screen = await render(<BranchHygieneSection />);
  await deleteDone();
  await expect
    .element(page.getByRole("button", { name: "Restore feature/done" }).first())
    .toBeVisible();
  await expect.element(page.getByText(/could not be deleted|kept:/)).not.toBeInTheDocument();
});
