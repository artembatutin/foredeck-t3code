// Foredeck sends no agent feedback. This only closes the report cards a thread kept from before, so
// none waits for an answer; either answer stores and sends nothing.
import {
  type AgentFeedbackAnswerInput,
  type AgentFeedbackRequestStatus,
  AgentFeedbackRequestError,
} from "@t3tools/contracts/agentFeedback";
import { CommandId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Threads from "../orchestration-v2/ThreadManagementService.ts";

const CARD_PREFIX = "turn-item:feedback-request:";

export class FeedbackStore extends Context.Service<
  FeedbackStore,
  {
    /** Closes a waiting card, once: Decline as declined, Send as not sent. */
    readonly answer: (
      input: AgentFeedbackAnswerInput,
    ) => Effect.Effect<void, AgentFeedbackRequestError>;
  }
>()("t3/feedback/FeedbackStore") {}

const make = Effect.gen(function* () {
  const threads = yield* Threads.ThreadManagementService;

  const answer = Effect.fn("FeedbackStore.answer")(function* (input: AgentFeedbackAnswerInput) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.thread_id": input.threadId,
      "agent_feedback.answer": input.answer,
    });
    const { turnItems } = yield* threads
      .getThreadRecords(input.threadId, ["turnItems"], {
        turnItemTypes: ["feedback_request"],
        messageRoles: [],
      })
      .pipe(
        Effect.mapError((cause) => new AgentFeedbackRequestError({ reason: "load_failed", cause })),
      );
    const item = turnItems.find((candidate) => candidate.id === input.turnItemId);
    // A fork lists the cards it inherited; only the thread that asked answers one.
    if (
      item?.type !== "feedback_request" ||
      item.threadId !== input.threadId ||
      item.runId === null ||
      item.nodeId === null ||
      !item.id.startsWith(CARD_PREFIX)
    ) {
      return yield* new AgentFeedbackRequestError({ reason: "not_found" });
    }
    if (item.feedbackStatus !== "pending") {
      return yield* new AgentFeedbackRequestError({ reason: "already_answered" });
    }
    const status: AgentFeedbackRequestStatus =
      input.answer === "decline" ? "declined" : "cancelled";
    yield* threads
      .dispatch({
        type: "feedback_request.record",
        commandId: CommandId.make(
          `feedback-request:${item.id.slice(CARD_PREFIX.length)}:${status}`,
        ),
        threadId: input.threadId,
        runId: item.runId,
        nodeId: item.nodeId,
        turnItemId: TurnItemId.make(item.id),
        preview: item.preview,
        feedbackStatus: status,
      })
      .pipe(
        Effect.mapError(
          (cause) => new AgentFeedbackRequestError({ reason: "record_failed", cause }),
        ),
      );
    if (status === "cancelled") {
      return yield* new AgentFeedbackRequestError({ reason: "feedback_off" });
    }
  });

  return FeedbackStore.of({ answer });
});

export const layer = Layer.effect(FeedbackStore, make);
