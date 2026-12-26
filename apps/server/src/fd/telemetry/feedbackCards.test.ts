/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import { assert, it } from "@effect/vitest";
import { NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as FeedbackStore from "../../feedback/FeedbackStore.ts";
import * as Threads from "../../orchestration-v2/ThreadManagementService.ts";

const threadId = ThreadId.make("thread-feedback");
const turnItemId = "turn-item:feedback-request:report-1";
const preview = {
  kind: "bug",
  subject: "t3_thread_read",
  expected: "items",
  actual: "none",
  workaround: "",
  trace: null,
};

/** Answers a card a thread kept from before; the store gets no database or analytics to write to. */
const answer = (input: { readonly answer: "send" | "decline" }, feedbackStatus = "pending") =>
  Effect.gen(function* () {
    const recorded: Array<{ readonly feedbackStatus: string; readonly preview: unknown }> = [];
    const threads = Layer.mock(Threads.ThreadManagementService)({
      getThreadRecords: () =>
        Effect.succeed({
          turnItems: [
            {
              type: "feedback_request",
              id: turnItemId,
              threadId,
              runId: RunId.make("run-1"),
              nodeId: NodeId.make("node-1"),
              preview,
              feedbackStatus,
            },
          ],
        }) as never,
      dispatch: (command) =>
        Effect.sync(() => {
          recorded.push(command as never);
          return {};
        }) as never,
    });
    const result = yield* Effect.gen(function* () {
      const store = yield* FeedbackStore.FeedbackStore;
      return yield* Effect.result(
        store.answer({ threadId, turnItemId: turnItemId as never, ...input }),
      );
    }).pipe(Effect.provide(FeedbackStore.layer.pipe(Layer.provide(threads))));
    return { result, recorded };
  });

it.effect("Send on a leftover feedback card closes it as not sent and sends nothing", () =>
  Effect.gen(function* () {
    const { result, recorded } = yield* answer({ answer: "send" });
    assert.deepEqual(
      recorded.map((command) => command.feedbackStatus),
      ["cancelled"],
    );
    assert.deepEqual(recorded[0]?.preview, preview);
    assert.isTrue(result._tag === "Failure" && result.failure.reason === "feedback_off");
  }),
);

it.effect("Decline closes a leftover card as declined", () =>
  Effect.gen(function* () {
    const { result, recorded } = yield* answer({ answer: "decline" });
    assert.deepEqual(
      recorded.map((command) => command.feedbackStatus),
      ["declined"],
    );
    assert.equal(result._tag, "Success");
  }),
);

it.effect("an answered card stays as it is", () =>
  Effect.gen(function* () {
    const { result, recorded } = yield* answer({ answer: "send" }, "declined");
    assert.deepEqual(recorded, []);
    assert.isTrue(result._tag === "Failure" && result.failure.reason === "already_answered");
  }),
);
