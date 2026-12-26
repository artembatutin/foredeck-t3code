import {
  EnvironmentId,
  NodeId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import * as Cause from "effect/Cause";
import { useLayoutEffect, useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

const respond = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  readEnvironmentScope: () => true,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => respond }));

import { act, render } from "../../../test/render";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { usePendingThreadRequests } from "../../components/chat/usePendingThreadRequests";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };

const prompt = {
  requestId: RuntimeRequestId.make("question-navigation"),
  createdAt: "2026-10-09T00:00:00.000Z",
  dismissible: false,
  responseCapability: "live" as const,
  questions: [0].map((index) => ({
    id: `question-${index}`,
    header: `Question ${index + 1}`,
    question: `Choose for question ${index + 1}`,
    options: [{ label: "Incremental", description: "One module at a time" }],
    multiSelect: false,
  })),
};

function questionProjection(threadId: ThreadId, requestIds = ["first"]) {
  const projection = makeThreadProjectionFixture();
  return {
    ...projection,
    thread: { ...projection.thread, id: threadId },
    runtimeRequests: requestIds.map((id) => ({
      id: RuntimeRequestId.make(id),
      nodeId: NodeId.make(id),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input" as const,
      status: "pending" as const,
      responseCapability: { type: "message" as const },
      createdAt: projection.updatedAt,
      resolvedAt: null,
    })),
    turnItems: requestIds.map((id, ordinal) => ({
      id: TurnItemId.make(id),
      threadId,
      runId: null,
      nodeId: NodeId.make(id),
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "completed" as const,
      title: null,
      startedAt: projection.updatedAt,
      completedAt: projection.updatedAt,
      updatedAt: projection.updatedAt,
      type: "user_input_request" as const,
      requestId: RuntimeRequestId.make(id),
      questions: prompt.questions,
    })),
  } satisfies OrchestrationV2ThreadProjection;
}

let requests: ReturnType<typeof usePendingThreadRequests>;

function Probe() {
  const promptRef = useRef("");
  const composerRef = useRef(null);
  const environmentId = threadRef.environmentId;
  const state = usePendingThreadRequests({
    environmentId,
    activeThreadId: threadRef.threadId,
    serverProjection: projection,
    pendingRequests: derivePendingThreadRequests(projection),
    supportsQuestionAttachments: false,
    composerDraftTarget: threadRef,
    setComposerDraftPrompt: () => {},
    promptRef,
    composerRef,
    setThreadError: () => {},
  });
  useLayoutEffect(() => {
    requests = state;
  });
  return null;
}

const projection = questionProjection(threadRef.threadId);
const answer = async () => {
  await act(() => requests.onSelectActivePendingUserInputOption("question-0", "Incremental"));
  await act(async () => requests.onAdvanceActivePendingUserInput());
};

it("sends an accepted answer once while its question is still in the thread", async () => {
  respond.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  await using _screen = await render(<Probe />);
  await answer();
  await answer();
  expect(respond).toHaveBeenCalledTimes(1);
  expect(requests.activePendingIsResponding).toBe(true);
});

it("lets an answer that was not sent be sent again", async () => {
  respond
    .mockReset()
    .mockResolvedValue({ _tag: "Failure", cause: Cause.fail(new Error("offline")) });
  await using _screen = await render(<Probe />);
  await answer();
  await answer();
  expect(respond).toHaveBeenCalledTimes(2);
  expect(requests.activePendingIsResponding).toBe(false);
});
