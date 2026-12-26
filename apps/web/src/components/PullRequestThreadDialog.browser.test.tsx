import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GitManagerError, type GitResolvePullRequestResult } from "@t3tools/contracts/git";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { gitEnvironment } from "~/state/git";
import { environmentSession } from "~/state/session";
import { render } from "../../test/render";
import { PullRequestThreadDialog } from "./PullRequestThreadDialog";

it("retries a failed pull request resolution from the error line", async () => {
  const target = { environmentId: EnvironmentId.make("resolution-retry-test"), cwd: "/repo" };
  const failure = AsyncResult.failure<GitResolvePullRequestResult, GitManagerError>(
    Cause.fail(
      new GitManagerError({
        operation: "resolvePullRequest",
        cwd: target.cwd,
        detail: "Timed out resolving pull request #77.",
      }),
    ),
  );
  let reads = 0;
  const failedResolution = Atom.make(() => {
    reads += 1;
    return failure;
  });
  using _resolve = vi
    .spyOn(gitEnvironment, "pullRequestResolution")
    .mockImplementation(() => failedResolution);

  await using _screen = await render(
    <AppAtomRegistryProvider>
      <PullRequestThreadDialog
        {...target}
        open
        initialReference="#77"
        threadId={ThreadId.make("resolution-retry-test")}
        onOpenChange={() => {}}
        onPrepared={() => {}}
      />
    </AppAtomRegistryProvider>,
  );

  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText(/Timed out resolving pull request #77\./)).toBeVisible();
  expect(reads).toBe(1);

  await userEvent.click(dialog.getByRole("button", { name: "Retry" }));
  expect(reads).toBe(2);
});

it("offers no Retry for a reference that does not parse", async () => {
  const target = { environmentId: EnvironmentId.make("resolution-invalid-test"), cwd: "/repo" };
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <PullRequestThreadDialog
        {...target}
        open
        initialReference={null}
        threadId={ThreadId.make("resolution-invalid-test")}
        onOpenChange={() => {}}
        onPrepared={() => {}}
      />
    </AppAtomRegistryProvider>,
  );

  const dialog = page.getByRole("dialog");
  await userEvent.fill(dialog.getByRole("textbox"), "not a reference");
  await expect.element(dialog.getByText(/URL, checkout command, 123, or #123\./)).toBeVisible();
  expect(dialog.getByRole("button", { name: "Retry" }).query()).toBeNull();
});

async function pressEnterInReferenceBox(
  name: string,
  worktreeUnavailableReason: string | undefined,
) {
  const environmentId = EnvironmentId.make(`${name}-env`);
  const threadId = ThreadId.make(`${name}-thread`);
  const pullRequest = {
    number: 42,
    title: "Add checkout",
    url: "https://github.com/acme/demo/pull/42",
    baseBranch: "main",
    headBranch: "feature/checkout",
    state: "open",
  } as const;
  const sessionAtom = Atom.make(
    AsyncResult.success({
      authenticated: true,
      scopes: [AuthSourceControlWriteScope, AuthOrchestrationOperateScope],
    }),
  );
  using _session = vi
    .spyOn(environmentSession, "sessionStateAtom")
    .mockReturnValue(sessionAtom as never);
  using _resolve = vi
    .spyOn(gitEnvironment, "pullRequestResolution")
    .mockReturnValue(Atom.make(AsyncResult.success({ pullRequest })) as never);
  using prepare = vi.spyOn(gitEnvironment.preparePullRequestThread, "run").mockReturnValue(
    Effect.succeed({
      pullRequest,
      branch: pullRequest.headBranch,
      worktreePath: null,
      isOnPullRequestHead: true,
    }) as never,
  );

  await using _screen = await render(
    <AppAtomRegistryProvider>
      <PullRequestThreadDialog
        environmentId={environmentId}
        cwd="/repo"
        open
        initialReference="#42"
        threadId={threadId}
        worktreeUnavailableReason={worktreeUnavailableReason}
        onOpenChange={() => {}}
        onPrepared={() => {}}
      />
    </AppAtomRegistryProvider>,
  );

  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Add checkout")).toBeVisible();
  await userEvent.click(dialog.getByRole("textbox"));
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(prepare).toHaveBeenCalled());
  return prepare.mock.calls.map(([, { input }]) => input.mode);
}

it("checks out locally on Enter when a worktree cannot be used", async () => {
  const modes = await pressEnterInReferenceBox(
    "enter-local",
    "Worktrees are unavailable for this project.",
  );
  expect(modes).toEqual(["local"]);
});

it("checks out in a worktree on Enter when a worktree can be used", async () => {
  const modes = await pressEnterInReferenceBox("enter-worktree", undefined);
  expect(modes).toEqual(["worktree"]);
});

it("fills the Local button when a worktree cannot be used", async () => {
  const environmentId = EnvironmentId.make("primary-local-env");
  using _resolve = vi
    .spyOn(gitEnvironment, "pullRequestResolution")
    .mockReturnValue(Atom.make(AsyncResult.initial<GitResolvePullRequestResult, never>(true)));

  await using _screen = await render(
    <AppAtomRegistryProvider>
      <PullRequestThreadDialog
        environmentId={environmentId}
        cwd="/repo"
        open
        initialReference={null}
        threadId={ThreadId.make("primary-local-thread")}
        worktreeUnavailableReason="Worktrees are unavailable for this project."
        onOpenChange={() => {}}
        onPrepared={() => {}}
      />
    </AppAtomRegistryProvider>,
  );

  const dialog = page.getByRole("dialog");
  const local = dialog.getByRole("button", { name: "Local" }).element();
  const worktree = dialog.getByRole("button", { name: "Worktree" }).element();
  const cancel = dialog.getByRole("button", { name: "Cancel" }).element();
  expect(worktree.className).toBe(cancel.className);
  expect(local.className).not.toBe(cancel.className);
});
