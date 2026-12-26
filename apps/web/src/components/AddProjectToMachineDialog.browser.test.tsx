import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectCloneSnapshot } from "@t3tools/contracts/projectClone";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { COPIED_FILES_MAX_COUNT } from "../lib/addProjectToMachine";

const clone = vi.hoisted(() => vi.fn());
const snapshots = vi.hoisted(() => vi.fn<() => ReadonlyArray<ProjectCloneSnapshot>>());

vi.mock(import("../lib/addProjectToMachine"), async (original) => ({
  ...(await original()),
  addProjectToMachine: clone,
}));
vi.mock(import("../state/projectClones"), async (original) => ({
  ...(await original()),
  // Clones land on the target machine only.
  useEnvironmentProjectClones: (environmentId) =>
    environmentId === "environment-2" ? snapshots() : [],
}));

const project = vi.hoisted(() => {
  let value: unknown = null;
  const listeners = new Set<() => void>();
  return {
    // Each test starts from no project and no listeners left by an earlier test.
    setup: (initial: unknown) => {
      value = initial;
      listeners.clear();
    },
    get: () => value,
    set: (next: unknown) => {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock(import("../state/entities"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await original()),
    readProject: (() => project.get()) as never,
    subscribeProject: ((_ref: unknown, listener: (value: unknown) => void) =>
      project.subscribe(() => listener(project.get()))) as never,
    useProject: (() => useSyncExternalStore(project.subscribe, project.get)) as never,
  };
});
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({
    environments: [
      { environmentId: EnvironmentId.make("environment-2") },
      {
        environmentId: EnvironmentId.make("environment-3"),
        serverConfig: {
          environment: {
            platform: { machine: "linux" },
            capabilities: { ignoredFileListing: true, ignoredFileSearch: true },
          },
        },
      },
    ],
  })) as never,
}));
const LISTED_FILES = { files: [{ path: ".env", byteLength: 12 }], truncated: true };
const listing = vi.hoisted(() => ({
  atom: null as unknown,
  // What the next request answers: the listed files, or an Error it fails with.
  answer: null as unknown,
  // While set, requests wait on it, so a test can see one in flight.
  gate: null as Promise<void> | null,
  requests: 0,
}));
vi.mock(import("../state/projects"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const Effect = await import("effect/Effect");
  const actual = await original();
  const request = Effect.suspend(() => {
    listing.requests += 1;
    const answer = listing.answer;
    return Effect.promise(() => listing.gate ?? Promise.resolve()).pipe(
      Effect.andThen(() =>
        answer instanceof Error ? Effect.fail(answer) : Effect.succeed(answer as never),
      ),
    );
  });
  return {
    ...actual,
    projectEnvironment: {
      ...actual.projectEnvironment,
      listIgnoredFiles: (() => (listing.atom ??= Atom.make(request))) as never,
    },
  };
});
vi.mock(import("../hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: (() => () => undefined) as never,
}));
vi.mock(import("../hooks/useAddProjectTargets"), async (original) => ({
  ...(await original()),
  useAddProjectTargets: () => [
    {
      environmentId: EnvironmentId.make("environment-2"),
      label: "Remote machine",
      machine: "linux",
    },
  ],
}));
vi.mock(import("../hooks/useLogicalProjectEnvironments"), async (original) => ({
  ...(await original()),
  useLogicalProjectEnvironments: (() => []) as never,
}));
vi.mock(import("../state/use-atom-command"), () => ({
  useAtomCommand: (() => async () => ({ _tag: "Success" })) as never,
}));
import {
  AddProjectToMachineDialogHost,
  openAddProjectToMachine,
} from "./AddProjectToMachineDialog";

const environmentId = EnvironmentId.make("environment-1");
const projectRef = scopeProjectRef(environmentId, ProjectId.make("project-1"));
const PROJECT = {
  environmentId,
  id: projectRef.projectId,
  title: "Repo",
  workspaceRoot: "/repo",
  repositoryIdentity: null,
};

const searchableProjectRef = scopeProjectRef(
  EnvironmentId.make("environment-3"),
  ProjectId.make("project-3"),
);
const SEARCHABLE_PROJECT = {
  ...PROJECT,
  environmentId: searchableProjectRef.environmentId,
  id: searchableProjectRef.projectId,
};

// Gives the test its own listing atom, so no answer is cached from an earlier test.
function answerIgnoredFiles(answer: unknown) {
  listing.atom = null;
  listing.answer = answer;
  listing.gate = null;
  listing.requests = 0;
  return {
    [Symbol.dispose]: () => {
      listing.atom = null;
      listing.gate = null;
    },
  };
}

describe("AddProjectToMachineDialog", () => {
  it("lists ignored files that failed to load again on Retry", async () => {
    project.setup(SEARCHABLE_PROJECT);
    using _listing = answerIgnoredFiles(new Error("Source machine is unreachable."));
    await using screen = await render(<AddProjectToMachineDialogHost />);

    await act(() =>
      openAddProjectToMachine({ projectRef: searchableProjectRef, targetEnvironmentId: null }),
    );
    const failed = screen.getByText("Source machine is unreachable.");
    await expect.element(failed).toBeVisible();
    const retry = screen.getByRole("button", { name: "Retry" });
    await expect.element(retry).toBeEnabled();
    await expect.element(screen.getByRole("checkbox", { name: /\.env/ })).not.toBeInTheDocument();
    const requestsBefore = listing.requests;

    const reply = Promise.withResolvers<void>();
    listing.gate = reply.promise;
    listing.answer = LISTED_FILES;
    await retry.click();
    expect(listing.requests).toBe(requestsBefore + 1);
    await expect.element(retry).toBeDisabled();
    await act(() => reply.resolve());

    await expect.element(failed).not.toBeInTheDocument();
    await expect.element(retry).not.toBeInTheDocument();
    await expect.element(screen.getByRole("checkbox", { name: /\.env/ })).toBeChecked();
  });

  it("shows no Retry when the ignored files load", async () => {
    project.setup(SEARCHABLE_PROJECT);
    using _listing = answerIgnoredFiles(LISTED_FILES);
    await using screen = await render(<AddProjectToMachineDialogHost />);

    await act(() =>
      openAddProjectToMachine({ projectRef: searchableProjectRef, targetEnvironmentId: null }),
    );
    await expect.element(screen.getByRole("checkbox", { name: /\.env/ })).toBeChecked();
    await expect.element(screen.getByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("keeps the move waiting in the clone dialog until project setup finishes", async () => {
    project.setup(PROJECT);
    const ready = Promise.withResolvers<ProjectId>();
    clone.mockImplementationOnce(() => ready.promise);
    const onReady = vi.fn();
    const targetEnvironmentId = EnvironmentId.make("environment-2");
    await using screen = await render(<AddProjectToMachineDialogHost />);

    await act(() => openAddProjectToMachine({ projectRef, targetEnvironmentId, onReady }));
    await screen.getByRole("textbox", { name: /^Folder on/ }).fill("/checkout");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("button", { name: "Starting…" })).toBeDisabled();
    expect(onReady).not.toHaveBeenCalled();
    const projectId = ProjectId.make("cloned-project");
    await act(() => ready.resolve(projectId));
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    expect(onReady).toHaveBeenCalledWith(scopeProjectRef(targetEnvironmentId, projectId));
  });

  it("says why the rest are greyed once All picks as many files as can be copied", async () => {
    project.setup(SEARCHABLE_PROJECT);
    const files = Array.from({ length: COPIED_FILES_MAX_COUNT + 1 }, (_, index) => ({
      path: `logs/${String(index).padStart(3, "0")}.log`,
      byteLength: 10,
    }));
    using _listing = answerIgnoredFiles({ files, truncated: false });
    await using screen = await render(<AddProjectToMachineDialogHost />);

    await act(() =>
      openAddProjectToMachine({ projectRef: searchableProjectRef, targetEnvironmentId: null }),
    );
    const limit = screen.getByText(
      `Up to ${COPIED_FILES_MAX_COUNT} files can be copied. Uncheck one to pick another.`,
    );
    const first = screen.getByRole("checkbox", { name: /logs\/000\.log/ });
    const last = screen.getByRole("checkbox", { name: /logs\/200\.log/ });
    await expect.element(first).not.toBeChecked();
    await expect.element(limit).not.toBeInTheDocument();

    await screen.getByRole("button", { name: "All" }).click();
    await expect.element(screen.getByText(/^200 of 201/)).toBeVisible();
    await expect.element(limit).toBeVisible();
    await expect.element(first).toBeChecked();
    await expect.element(last).not.toBeChecked();
    await expect.element(last).toBeDisabled();

    await first.click();
    await expect.element(first).not.toBeChecked();
    await expect.element(limit).not.toBeInTheDocument();
    await expect.element(last).toBeEnabled();
  });
});
