import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { callerToolClass, isClassifiedTool } from "./callerTools.ts";
import { assistantInstructionsForThread } from "./index.ts";
import { assistantProject, assistantProjectRefusal, managesAssignment } from "./projectScope.ts";
import { AssistantToolkit } from "./tools.ts";
import { assistantToolRefusal } from "./toolPolicy.ts";

it("tells an agent which words are scope and that authorization is only authorization", () => {
  const revise = AssistantToolkit.tools.assistant_revise_brief.description ?? "";
  assert.include(revise, "durable scope");
  assert.include(revise, "conversationNotes");
  assert.include(revise, "never reach the Work item, the worker or the scope");
  assert.include(revise, "Record authorization only as executionAuthorized");
  const capture = AssistantToolkit.tools.assistant_capture_work.description ?? "";
  assert.include(capture, "never its conversation notes");
  assert.include(capture, "at most 80 characters");
  assert.include(capture, "keeps its title");
  // Factory refuses a parent delivery, so neither offers one; both name Factory's way to split.
  assert.notMatch(capture, /kind parent|, parent\b|a parent's plan/);
  assert.include(capture, "Pass kind single");
  assert.include(capture, "Break down in Work");
  const role = assistantInstructionsForThread("fd-assistant-owner") ?? "";
  assert.include(role, "conversationNotes");
  assert.include(role, "never as a decision or constraint");
  assert.notMatch(role, /kind parent|, parent\b|a parent's plan|Markdown sources only/);
  assert.include(role, "as kind single.");
  assert.include(role, "Break down in Work");
  // The owner's start is theirs: no tool of the assistant's reaches it.
  assert.isFalse(Object.keys(AssistantToolkit.tools).some((name) => name.includes("authoriz")));
  assert.isFalse(Object.keys(AssistantToolkit.tools).some((name) => name.includes("review")));
});
type ToolCall = { readonly tool: string; readonly arguments?: unknown };

it("classes factory_queue as refused beside factory_deliver, not by falling through", () => {
  assert.isTrue(isClassifiedTool("factory_queue"));
  assert.strictEqual(callerToolClass("factory_queue"), "refuse");
  assert.strictEqual(callerToolClass("factory_queue"), callerToolClass("factory_deliver"));
});

it("classes factory_control as refused beside factory_deliver, not by falling through", () => {
  assert.isTrue(isClassifiedTool("factory_control"));
  assert.strictEqual(callerToolClass("factory_control"), "refuse");
  assert.strictEqual(callerToolClass("factory_control"), callerToolClass("factory_deliver"));
});

it("classes factory_wait as allowed beside factory_status, not by falling through", () => {
  assert.isTrue(isClassifiedTool("factory_wait"));
  assert.strictEqual(callerToolClass("factory_wait"), "allow");
  assert.strictEqual(callerToolClass("factory_wait"), callerToolClass("factory_status"));
});

it("classes factory_guide as allowed beside factory_status, not by falling through", () => {
  assert.isTrue(isClassifiedTool("factory_guide"));
  assert.strictEqual(callerToolClass("factory_guide"), "allow");
  assert.strictEqual(callerToolClass("factory_guide"), callerToolClass("factory_status"));
});

it("routes manager worker mutations through the queue without restricting ordinary project agents", () => {
  const refused: ReadonlyArray<ToolCall> = [
    ...[
      "t3_thread_launch",
      "create_threads",
      "delegate_task",
      "schedule_task",
      "run_scheduled_task_now",
      "t3_thread_send",
      "t3_thread_send_attachments",
      "t3_thread_interrupt",
      "t3_worktree_handoff",
      "t3_environment_link",
      "watch_pull_request",
      "work_start_thread",
      "factory_ask",
      "factory_queue",
      "factory_control",
      // A tool nobody classified yet is refused rather than reached by falling through.
      "some_tool_published_later",
    ].map((tool) => ({ tool })),
    { tool: "t3_pending_request", arguments: { action: "respond" } },
    { tool: "t3_thread_configure", arguments: { modelSelection: { provider: "codex" } } },
    { tool: "t3_thread_transfer", arguments: { action: "fork" } },
    { tool: "t3_thread_transfer", arguments: { action: "merge_back" } },
    { tool: "t3_queue", arguments: { action: "edit" } },
    { tool: "t3_queue", arguments: { action: "promote_to_steer" } },
    { tool: "t3_queue", arguments: { action: "cancel" } },
    { tool: "t3_queue", arguments: { action: "reorder" } },
    { tool: "t3_workflow", arguments: { action: "cancel" } },
    { tool: "t3_workflow", arguments: { action: "start" } },
    // An action-taking tool without a known action is refused.
    { tool: "t3_queue" },
  ];
  for (const call of refused) {
    const label = `${call.tool} ${JSON.stringify(call.arguments)}`;
    assert.isDefined(assistantToolRefusal("fd-assistant-owner", [call]), label);
    assert.isUndefined(assistantToolRefusal("ordinary-worker", [call]));
    assert.isUndefined(assistantToolRefusal(undefined, [call]));
  }
  const allowed: ReadonlyArray<ToolCall> = [
    ...[
      ...Object.keys(AssistantToolkit.tools),
      "t3_thread_read",
      "t3_thread_configure",
      "t3_project_list",
      "work_list",
      "work_read",
      "work_update",
      "work_comment",
    ].map((tool) => ({ tool })),
    { tool: "t3_pending_request", arguments: { action: "read" } },
    { tool: "t3_queue", arguments: { action: "list" } },
    { tool: "t3_thread_transfer", arguments: { action: "status" } },
  ];
  for (const call of allowed) {
    const label = `${call.tool} ${JSON.stringify(call.arguments)}`;
    assert.isUndefined(assistantToolRefusal("fd-assistant-owner", [call]), label);
  }
});

it("refuses a whole batch when any of its calls is refused", () => {
  const read = { tool: "t3_thread_read" };
  assert.isUndefined(assistantToolRefusal("fd-assistant-owner", [read, { tool: "work_read" }]));
  assert.isDefined(
    assistantToolRefusal("fd-assistant-owner", [read, { tool: "t3_thread_send" }, read]),
  );
});

it("keeps a project's assistant in its own project and leaves the earlier assistant unscoped", () => {
  const alpha = ProjectId.make("alpha");
  const beta = ProjectId.make("beta");
  const own = { id: ThreadId.make("fd-assistant-project-alpha"), projectId: alpha };
  const everyProject = { id: ThreadId.make("fd-assistant-owner"), projectId: alpha };
  assert.equal(assistantProject(own), alpha);
  assert.isUndefined(assistantProjectRefusal(own, alpha));
  assert.include(assistantProjectRefusal(own, beta) ?? "", "only in project alpha");
  assert.isUndefined(assistantProject(everyProject));
  assert.isUndefined(assistantProjectRefusal(everyProject, beta));

  // What the earlier assistant queued in a project passes to that project's assistant.
  const queued = { managerThreadId: everyProject.id, projectId: alpha };
  assert.isTrue(managesAssignment(everyProject.id, queued));
  assert.isTrue(managesAssignment(own.id, queued));
  assert.isFalse(managesAssignment(ThreadId.make("fd-assistant-project-beta"), queued));

  const scoped = assistantInstructionsForThread(own.id) ?? "";
  assert.include(scoped, "assistant for one project");
  assert.notInclude(scoped, "t3_project_list");
  assert.include(assistantInstructionsForThread(everyProject.id) ?? "", "t3_project_list");
});

it("refuses an assistant linking its own conversation to a pull request, and says to read it instead", () => {
  const present = assistantToolRefusal("fd-assistant-owner", [{ tool: "factory_deliver" }]);
  for (const threadId of ["fd-assistant-project-alpha", "fd-assistant-owner"]) {
    for (const tool of ["link_pull_request", "link_pull_requests"]) {
      const refusal = assistantToolRefusal(threadId, [{ tool }]);
      assert.include(refusal ?? "", "pull_request_read", `${threadId} ${tool}`);
      assert.notStrictEqual(refusal, present);
      // A batch with a link in it is refused whole.
      assert.isDefined(assistantToolRefusal(threadId, [{ tool: "pull_request_read" }, { tool }]));
      assert.isUndefined(assistantToolRefusal("ordinary-worker", [{ tool }]));
    }
    for (const tool of [
      "unlink_pull_request",
      "unlink_pull_requests",
      "pull_request_read",
      "list_thread_pull_requests",
    ]) {
      assert.isUndefined(assistantToolRefusal(threadId, [{ tool }]), `${threadId} ${tool}`);
    }
  }
  // Every other refusal keeps the present text.
  assert.include(present ?? "", "Use assistant_assign, assistant_control or assistant_answer.");
  assert.notInclude(present ?? "", "pull_request_read");
});
