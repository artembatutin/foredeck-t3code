import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// The draft route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
// The picker scrolls its list, so an unstyled one runs off the page.
import "~/index.css";

// The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

it("the composer's project picker starts a thread without a project", async () => {
  const scratchProjectId = ProjectId.make("project-scratch");
  using _environment = installFakeEnvironment([], {
    extraProjects: [
      { id: ProjectId.make("project-alpha"), title: "alpha" },
      { id: scratchProjectId, title: "scratch" },
    ],
    scratchWorkspaceRoot: "/workspace/scratch",
  });
  using _scratchRpc = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.succeed({ projectId: scratchProjectId }),
  );

  const draftId = DraftId.make("draft-scratch-picker");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId);

  await using _app = await openApp(`/draft/${draftId}`);

  const trigger = page.getByRole("combobox", { name: "Project: render" });
  await expect.element(trigger).toBeVisible();
  await trigger.click();

  // The draft's own project leads, and the scratch project is only offered as No project.
  await vi.waitFor(() => {
    expect(
      page
        .getByRole("option")
        .elements()
        .map((option) => option.textContent),
    ).toEqual([
      expect.stringMatching(/^No project/),
      expect.stringContaining("render"),
      expect.stringContaining("alpha"),
      "Add project",
    ]);
  });
  await page.getByRole("option", { name: /^No project/ }).click();

  await expect
    .element(page.getByRole("heading", { name: "What should we work on?" }))
    .toBeVisible();
  await expect.element(page.getByRole("combobox", { name: "Project: No project" })).toBeVisible();
});
