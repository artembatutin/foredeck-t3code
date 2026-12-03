import { assert, it } from "@effect/vitest";

import { assistantInstructionsForThread } from "./index.ts";
import { assistantToolRefusal } from "./toolPolicy.ts";

const call = (tool: string) => [{ tool }];

it("refuses factory_deliver on an assistant thread as it refuses work_start_thread", () => {
  const refusal = assistantToolRefusal("fd-assistant-owner", call("factory_deliver"));
  assert.isDefined(refusal);
  assert.strictEqual(
    refusal,
    assistantToolRefusal("fd-assistant-owner", call("work_start_thread")),
  );
  // Only the project assistant's own threads go through the queue.
  assert.isUndefined(assistantToolRefusal("ordinary-worker", call("factory_deliver")));
  assert.isUndefined(assistantToolRefusal(undefined, call("factory_deliver")));
});

it("lets an assistant thread read deliveries with factory_status", () => {
  assert.isUndefined(assistantToolRefusal("fd-assistant-owner", call("factory_status")));
});

it("tells every assistant to read factory_status and never promise a later report", () => {
  for (const threadId of ["fd-assistant-project-alpha", "fd-assistant-owner"]) {
    const role = assistantInstructionsForThread(threadId) ?? "";
    // It replies only when the owner writes, so a promise to report back would be broken.
    assert.include(role, "never promise to notify");
    assert.include(role, "Factory section");
    // Deliveries started from Work have no assignment notices; the delivery itself is the truth.
    assert.include(role, "call factory_status");
    assert.include(role, "Never report a delivery's state from memory or from notices alone");
  }
});

it("keeps factory_deliver and work_start_thread refused beside the capture tools, which point at capture", () => {
  for (const name of ["factory_deliver", "work_start_thread"]) {
    assert.include(
      assistantToolRefusal("fd-assistant-owner", call(name)) ?? "",
      "assistant_capture_work",
    );
  }
  for (const name of ["assistant_capture_work", "assistant_abandon_capture"]) {
    assert.isUndefined(assistantToolRefusal("fd-assistant-owner", call(name)));
  }
});
