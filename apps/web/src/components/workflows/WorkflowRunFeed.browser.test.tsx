/* oxlint-disable t3code/no-mock-soup-in-tests -- the feed reads its run through server-backed atoms; the test needs a run that changes under it. */
import type { WorkflowRunNode } from "@t3tools/client-runtime/workflows";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowQuestion, WorkflowRun } from "@t3tools/contracts/workflow";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { WorkflowRunFeed } from "./WorkflowRunFeed";

const environmentId = EnvironmentId.make("laptop");
const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString();
const run = (fields: Partial<WorkflowRun> & Pick<WorkflowRun, "runId" | "title">): WorkflowRun => ({
  workflow: "release",
  version: 1,
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: at(0),
  updatedAt: at(5),
  endedAt: null,
  ...fields,
});
const question: WorkflowQuestion = {
  runId: "ship",
  name: "approve",
  request: { title: "Ship release 1.2?", choices: ["Ship", "Hold"] },
  askedAt: at(4),
  thread: null,
};

const state = vi.hoisted(() => ({
  permitted: true,
  shown: null as unknown,
  detailError: null as string | null,
  detailPending: false,
  detailRefresh: (() => {}) as () => void,
}));
const canOperate = Atom.make(true);
const cannotOperate = Atom.make(false);

function setup(given: Partial<typeof state> = {}) {
  Object.assign(state, {
    permitted: true,
    detailError: null,
    detailPending: false,
    detailRefresh: () => {},
    ...given,
  });
}

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const permissionAtom = () => (state.permitted ? canOperate : cannotOperate);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      workflowRun: ((target: { readonly input: unknown }) => target.input) as never,
      answerWorkflowQuestion: {
        ...actual.serverEnvironment.answerWorkflowQuestion,
        permissionAtom,
      },
      resumeWorkflowRun: { ...actual.serverEnvironment.resumeWorkflowRun, permissionAtom },
      cancelWorkflowRun: { ...actual.serverEnvironment.cancelWorkflowRun, permissionAtom },
    },
  };
});
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: state.detailError === null ? { run: state.shown, steps: [], references: [] } : null,
    error: state.detailError,
    isPending: state.detailPending,
    refresh: state.detailRefresh,
  })) as never,
}));
vi.mock("../ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <div>{text}</div>,
}));

function feed(shown: WorkflowRun, questions: WorkflowRunNode["questions"] = []) {
  state.shown = shown;
  return (
    <WorkflowRunFeed
      environmentId={environmentId}
      node={{ run: shown, children: [], questions }}
      parent={null}
      shownTab={null}
      onSelect={vi.fn()}
      onOpenThread={vi.fn()}
      onOpenReference={vi.fn()}
    />
  );
}
const shipping = run({ runId: "ship", title: "Release 1.2", status: "waiting" });
const running = run({ runId: "sync", title: "Sync labels" });
const paused = run({ runId: "sync", title: "Sync labels", status: "paused", detail: "503" });

describe("WorkflowRunFeed", () => {
  it("offers Retry when a run's steps did not load, and reads them again", async () => {
    const refresh = vi.fn();
    setup({ detailError: "The server did not answer.", detailRefresh: refresh });
    {
      await using screen = await render(feed(shipping));
      await expect.element(screen.getByText("The server did not answer.")).toBeVisible();
      await screen.getByRole("button", { name: "Retry" }).click();
      expect(refresh).toHaveBeenCalledTimes(1);
    }

    // While that read runs, Retry waits for it.
    state.detailPending = true;
    await using screen = await render(feed(shipping));
    await expect.element(screen.getByRole("button", { name: "Retry" })).toBeDisabled();
  });

  it("says why a session that may only read cannot answer or resume", async () => {
    setup({ permitted: false });
    {
      await using screen = await render(feed(shipping, [question]));
      await expect
        .element(screen.getByRole("button", { name: "Ship", exact: true }))
        .toBeDisabled();
      await expect
        .element(screen.getByText("This connection can read runs but not answer them."))
        .toBeVisible();
    }

    await using screen = await render(feed(paused));
    await expect.element(screen.getByRole("button", { name: "Resume" })).toBeDisabled();
    await expect
      .element(screen.getByText("This connection can read runs but not resume them."))
      .toBeVisible();
  });

  it("says nothing of reading only where the session may answer and resume", async () => {
    setup();
    await using screen = await render(feed(shipping, [question]));
    await expect.element(screen.getByRole("button", { name: "Ship", exact: true })).toBeEnabled();
    await expect.element(screen.getByText(/can read runs but not/)).not.toBeInTheDocument();
    await screen.rerender(feed(paused));
    await expect.element(screen.getByRole("button", { name: "Resume" })).toBeEnabled();
    await expect.element(screen.getByText(/can read runs but not/)).not.toBeInTheDocument();
  });

  it("says a running run cannot be stopped from a session that may not operate", async () => {
    setup({ permitted: false });
    await using screen = await render(feed(running));
    await expect.element(screen.getByRole("button", { name: "Stop" })).toBeDisabled();
    await expect
      .element(screen.getByText("This connection can read runs but not cancel them."))
      .toBeVisible();
  });

  it("says nothing of stopping where the session may cancel, or once the run ended", async () => {
    setup();
    await using screen = await render(feed(running));
    await expect.element(screen.getByRole("button", { name: "Stop" })).toBeEnabled();
    await expect.element(screen.getByText(/can read runs but not/)).not.toBeInTheDocument();

    setup({ permitted: false });
    await using ended = await render(feed({ ...running, status: "completed", endedAt: at(2) }));
    await expect.element(ended.getByRole("heading", { name: "Sync labels" })).toBeVisible();
    await expect.element(ended.getByText(/can read runs but not/)).not.toBeInTheDocument();
  });
});
