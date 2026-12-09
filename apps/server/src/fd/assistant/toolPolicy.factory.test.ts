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

it("tells every assistant to check a delivery from its pull request and report it in four parts", () => {
  for (const threadId of ["fd-assistant-project-alpha", "fd-assistant-owner"]) {
    const role = assistantInstructionsForThread(threadId) ?? "";
    const factory = role.split("\n\n").find((paragraph) => paragraph.includes("executor factory"));
    assert.isDefined(factory);
    assert.include(factory, "pull_request_read");
    // The checkout's local main can be behind the remote, so it shows defects the PR does not have.
    assert.include(factory, "never judge a delivery from the project checkout's local branches");
    assert.include(factory, "always all four: implemented, tested, integrated, deployed");
    // Merging deploys nothing.
    assert.include(factory, "deployment was not checked");
    // Non-Factory assignments still verify with assistant_verify.
    assert.include(role, "then use assistant_verify to record evidence");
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

it("tells every assistant to name the idea it is on and say what it added when it captures", () => {
  for (const threadId of ["fd-assistant-project-alpha", "fd-assistant-owner"]) {
    const role = assistantInstructionsForThread(threadId) ?? "";
    // A reply to "the slow list first" must show which idea it was taken for.
    assert.include(role, "open your reply by naming the idea by its short title");
    assert.include(role, "Keep the symptoms and examples the owner named in the owner's own words");
    const capture = role
      .split("\n\n")
      .find((paragraph) => paragraph.includes("assistant_capture_work creates"));
    assert.isDefined(capture);
    // Criteria the owner never stated must be visible in the reply that reports the capture.
    assert.include(capture, "marking each one the owner did not state as added by you");
    assert.include(capture, "one line for each assumption you made without asking the owner");
    assert.include(capture, "criteria only and not the whole item");
  }
});

it("tells every assistant when keeping the owner's own edit may carry their go-ahead", () => {
  for (const threadId of ["fd-assistant-project-alpha", "fd-assistant-owner"]) {
    const role = assistantInstructionsForThread(threadId) ?? "";
    const capture = role
      .split("\n\n")
      .find((paragraph) => paragraph.includes("assistant_capture_work creates"));
    assert.isDefined(capture);
    assert.include(capture, "keepItem only if they said to keep it as it stands");
    // Nothing new was written, so their go-ahead in that same message stands; otherwise ask.
    assert.include(capture, "a go-ahead the owner gave in that same message may then be saved");
    assert.include(capture, "without one in that message, ask for it");
  }
});
