import { ProjectId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { FactoryMcpFailure, FactoryPlan, FactoryReview } from "@t3tools/contracts/fd/factory";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { WorkService } from "../../work-management/index.ts";
import * as FactoryQuestions from "../FactoryQuestions.ts";
import * as FactoryService from "../FactoryService.ts";

/**
 * The `factory_*` MCP tools: a reviewer's or planner's submission, one agent of a delivery asking
 * another, and any agent reading, starting or controlling a delivery. Every failure is a Factory
 * failure or a refusal the access layer raises before the handler runs, so both are declared.
 */

/**
 * The schema shows the review's shape, but any value decodes: the server judges it, so a
 * malformed review comes back as a failure the reviewer can correct, counted toward the round's
 * one retry, instead of a protocol error. A review sent as a JSON string is parsed first.
 */
const SubmittedReview = Schema.Union([
  FactoryReview,
  Schema.fromJsonString(Schema.Unknown).annotate({
    description: "Compatibility-only JSON encoding of the review object.",
  }),
  Schema.Unknown,
]).annotate({
  description: "The whole review: verdict, findings, acceptance and missing_evidence.",
});

/** Like the review: any value decodes, and the server judges it. */
const SubmittedPlan = Schema.Union([
  FactoryPlan,
  Schema.fromJsonString(Schema.Unknown).annotate({
    description: "Compatibility-only JSON encoding of the plan object.",
  }),
  Schema.Unknown,
]).annotate({
  description: "The whole plan: its tasks in delivery order, and an optional note.",
});

/** Strings, not the branded ids: a malformed one is a not-found answer, not a protocol error. */
const DeliveryReference = Schema.String.check(Schema.isBetweenLength(1, 256)).annotate({
  description: "A Factory delivery id.",
});
const ItemReference = Schema.String.check(Schema.isBetweenLength(1, 2048)).annotate({
  description:
    "The Work item, as work_read takes it: `<sourceId>:<itemId>`, a key such as `fd-7k3qa2`, `#123` or `PROJ-12`, or the item's URL.",
});
const SourceId = Schema.String.check(Schema.isBetweenLength(1, 256)).annotate({
  description: "Work source id, needed only when several sources could hold the item.",
});
const TargetProject = ProjectId.annotate({
  description:
    "Project whose Work sources resolve the item, or whose next Ready item next starts; by default the calling thread's.",
});
const StatusProject = ProjectId.annotate({
  description:
    "Project whose Work sources resolve the item, or whose picture to read when neither delivery nor item is passed; by default the calling thread's.",
});
export const NEXT_READY_DESCRIPTION =
  "true starts the next Ready item of projectId instead of a named item: the Ready item of highest priority, then the oldest (factory_guide says what makes an item Ready). Pass it instead of item.";
const NextReady = Schema.Boolean.annotate({ description: NEXT_READY_DESCRIPTION });
const QueueProject = ProjectId.annotate({
  description:
    "Project whose Work sources resolve the items and whose queue is answered; by default the calling thread's.",
});
const ReadyLabel = TrimmedNonEmptyString.check(Schema.isMaxLength(256)).annotate({
  description: "With next, only items with this label are considered.",
});

export const FactoryToolkit = Toolkit.make(
  Tool.make("factory_submit_review", {
    description:
      "Submit your Factory review of the verified commit. Only the reviewer thread of an active Factory review may call it. One submission is accepted per round: an invalid review comes back with the problems to correct, so correct them and call it again; a second invalid one blocks the delivery.",
    parameters: Schema.Struct({ review: SubmittedReview }),
    success: Schema.Unknown,
    failure: Schema.Union([FactoryMcpFailure, OrchestratorMcpFailure]),
    failureMode: "return",
    dependencies: [
      FactoryService.FactoryService,
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
    ],
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("factory_submit_plan", {
    description:
      "Submit your Factory plan for the Work item. Only the planner thread of an active Factory plan may call it. One submission is accepted per round: an invalid plan comes back with the problems to correct, so correct them and call it again; a second invalid one blocks the delivery. An empty task list ends planning with your note.",
    parameters: Schema.Struct({ plan: SubmittedPlan }),
    success: Schema.Unknown,
    failure: Schema.Union([FactoryMcpFailure, OrchestratorMcpFailure]),
    failureMode: "return",
    dependencies: [
      FactoryService.FactoryService,
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
    ],
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("factory_submit_done", {
    description:
      "Factory author only: report that your item is already done on the base branch, with nothing committed or changed, then end your turn. Factory verifies the untouched branch and a reviewer checks the report; when both pass, the delivery ends done without a pull request.",
    parameters: Schema.Struct({
      summary: Schema.String.check(Schema.isBetweenLength(1, 2000)).annotate({
        description: "Where the work is, in a sentence or two.",
      }),
      commits: Schema.Array(Schema.String.check(Schema.isBetweenLength(1, 200)))
        .check(Schema.isMaxLength(20))
        .annotate({ description: "Base branch commits that do the work." }),
      files: Schema.Array(Schema.String.check(Schema.isBetweenLength(1, 500)))
        .check(Schema.isMaxLength(50))
        .annotate({ description: "Files that hold the work." }),
      tests: Schema.Array(Schema.String.check(Schema.isBetweenLength(1, 500)))
        .check(Schema.isBetweenLength(1, 50))
        .annotate({ description: "Test files that show it." }),
    }),
    success: Schema.Unknown,
    failure: Schema.Union([FactoryMcpFailure, OrchestratorMcpFailure]),
    failureMode: "return",
    dependencies: [
      FactoryService.FactoryService,
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
    ],
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("factory_ask_owner", {
    description:
      "Factory author only: say that your task cannot go further without the owner, then end your turn without committing a workaround. Use it only for what only the owner can decide or supply (a choice the item leaves open, an approval, credentials, an asset), never for what you can read or decide yourself. When your turn ends, the delivery waits for the owner with these questions, instead of asking you for a commit; their answer comes back to you as your next turn.",
    parameters: Schema.Struct({
      questions: Schema.Array(Schema.String.check(Schema.isBetweenLength(1, 500)))
        .check(Schema.isBetweenLength(1, 5))
        .annotate({
          description:
            "Each question or missing thing, self-contained, with the options you see where there are some.",
        }),
    }),
    success: Schema.Unknown,
    failure: Schema.Union([FactoryMcpFailure, OrchestratorMcpFailure]),
    failureMode: "return",
    dependencies: [
      FactoryService.FactoryService,
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
    ],
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("factory_ask", {
    description: `Optional: ask another agent of your Factory delivery a question and get its reply. Only the agent whose run the delivery awaits may ask, up to ${FactoryQuestions.QUESTIONS_PER_RUN} times per run. The question runs as a read-only turn on that agent's thread; the answer is its final message, or answered false when none came within ${FactoryQuestions.ANSWER_WAIT_MS / 60_000} minutes. Treat the answer as a claim to check, not evidence.`,
    parameters: Schema.Struct({
      to: Schema.String.check(Schema.isBetweenLength(1, 64)).annotate({
        description:
          "planner (a child's parent planner too), author, reviewer for the built-in code review, or a project reviewer's id.",
      }),
      question: Schema.String.check(
        Schema.isBetweenLength(1, FactoryQuestions.QUESTION_MAX_CHARS),
      ).annotate({ description: "One self-contained question." }),
    }),
    success: Schema.Unknown,
    failure: Schema.Union([FactoryMcpFailure, OrchestratorMcpFailure]),
    failureMode: "return",
    dependencies: [
      FactoryQuestions.FactoryQuestions,
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
    ],
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("factory_status", {
    description:
      "Read where Factory stands, three ways. Pass delivery for one delivery. Pass item for every delivery of that Work item, newest first. Each shows its status, stage, rounds, allowance left, pull request, branch, threads, verify receipt, reviews and, when blocked, what needs the owner. Pass neither for a project's whole picture (projectId, else your thread's): its settings, active deliveries, what holds the next automatic start, the main check, what finished in the last 24 hours, each with its repair rounds and the stage runs that did not pass, and how far this build is behind. Its queue lists the items with the queue label in the order next would start them, and notStarting says why each other labeled todo item will not start: blocked, held, needs_owner, open_thread, delivering or start_failed, whose retryAt is when Factory tries it again by itself. When the project refuses every start, each item carries that refusal's code as its reason, with its message.",
    parameters: Schema.Struct({
      delivery: Schema.optionalKey(DeliveryReference),
      item: Schema.optionalKey(ItemReference),
      sourceId: Schema.optionalKey(SourceId),
      projectId: Schema.optionalKey(StatusProject),
    }),
    success: Schema.Unknown,
    failure: Schema.Union([FactoryMcpFailure, OrchestratorMcpFailure]),
    failureMode: "return",
    dependencies: [
      FactoryService.FactoryService,
      WorkService.WorkService,
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
    ],
  }).annotate(Tool.Readonly, true),
  Tool.make("factory_guide", {
    description:
      "Read once before you write, queue or follow Work items for Factory: what Ready means, how the queue picks, what makes an item Factory can finish, and what to do when a delivery blocks. Also answers this project's queue label and how it starts and merges.",
    parameters: Schema.Struct({
      projectId: Schema.optionalKey(
        ProjectId.annotate({
          description: "Project whose Factory settings to answer; by default the calling thread's.",
        }),
      ),
    }),
    success: Schema.Unknown,
    failure: Schema.Union([FactoryMcpFailure, OrchestratorMcpFailure]),
    failureMode: "return",
    dependencies: [
      FactoryService.FactoryService,
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
    ],
  }).annotate(Tool.Readonly, true),
  Tool.make("factory_wait", {
    description:
      "Wait for a Factory delivery to change: with delivery, until its status or stage changes; without, until any delivery of the project starts, ends, blocks or stops. Answers at once when the delivery has already ended or is blocked. On timeout it answers changed false: call again, or end your turn and look later with schedule_task.",
    parameters: Schema.Struct({
      delivery: Schema.optionalKey(DeliveryReference),
      projectId: Schema.optionalKey(
        ProjectId.annotate({
          description:
            "Project whose deliveries to wait on when delivery is not passed; by default the calling thread's.",
        }),
      ),
      timeoutSeconds: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 })).annotate({
          description: "How long to wait, 1 to 600 seconds; 300 by default.",
        }),
      ),
    }),
    success: Schema.Unknown,
    failure: Schema.Union([FactoryMcpFailure, OrchestratorMcpFailure]),
    failureMode: "return",
    dependencies: [
      FactoryService.FactoryService,
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
    ],
  }).annotate(Tool.Readonly, true),
  Tool.make("factory_deliver", {
    description:
      "Start a Factory delivery of a Work item: an author thread on a new worktree and branch, server-run verification, review and repair rounds, then a pull request. Its threads never run in a broader runtime mode than yours. An item can have one delivery that is not done or cancelled; follow it with factory_status. Pass exactly one of item and next: true. With next, Factory delivers the project's next Ready item as a single item, optionally only among items with label; when nothing is Ready it starts nothing and answers nothingReady, with incomplete true when a Work source could not be listed whole. While the project already has its Deliveries at once in progress, next starts nothing and answers atLimit, with the active count and the limit. While the project's last main check failed, next starts nothing and answers paused with reason main_check_failed, the commit and the log path. While two or more deliveries are blocked for the same reason at the same stage, next starts nothing and answers paused with that reason, the stage and the blocked items. While the project's main check is still running after a merge, next starts nothing and answers waiting with reason main_check_running and the commit. While a delivery waits for a usage limit to reset, next starts nothing and answers waiting with reason usage_limited and resetAt; Factory starts the next item by itself once the limit resets. New to this project's Factory? Read factory_guide once first.",
    // Other keys are kept, not published: a caller that still passes the retired kind parent is
    // refused rather than quietly given a single delivery.
    parameters: Schema.StructWithRest(
      Schema.Struct({
        item: Schema.optionalKey(ItemReference),
        next: Schema.optionalKey(NextReady),
        label: Schema.optionalKey(ReadyLabel),
        sourceId: Schema.optionalKey(SourceId),
        projectId: Schema.optionalKey(TargetProject),
      }),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ),
    success: Schema.Unknown,
    failure: Schema.Union([FactoryMcpFailure, OrchestratorMcpFailure]),
    failureMode: "return",
    dependencies: [
      FactoryService.FactoryService,
      WorkService.WorkService,
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
    ],
  }),
  Tool.make("factory_queue", {
    description:
      "Queue Work items for Factory, or take them out of the queue. Queued items are delivered one after another, by priority and then age, as the project's Factory settings allow. add also releases an item held after a cancelled or failed delivery. Answers each item's place in the queue, or why it will not start. Follow the queue with factory_status. New to this project's Factory? Read factory_guide once first.",
    parameters: Schema.Struct({
      items: Schema.Array(ItemReference)
        .check(Schema.isBetweenLength(1, 20))
        .annotate({ description: "1 to 20 Work items, each as work_read takes it." }),
      action: Schema.Literals(["add", "remove"]).annotate({
        description:
          "add puts each item in the queue and never changes its status; remove takes it out, leaving a delivery already running alone.",
      }),
      sourceId: Schema.optionalKey(SourceId),
      projectId: Schema.optionalKey(QueueProject),
    }),
    success: Schema.Unknown,
    failure: Schema.Union([FactoryMcpFailure, OrchestratorMcpFailure]),
    failureMode: "return",
    dependencies: [
      FactoryService.FactoryService,
      WorkService.WorkService,
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
    ],
  }),
  Tool.make("factory_control", {
    description:
      "Stop, resume or cancel one Factory delivery. stop ends it after its current step. resume continues a stopped or blocked delivery from its checkpoint, with a fresh retry allowance. cancel ends it at once, interrupts its agents and leaves its branch to the project's cleanup setting; the item can be delivered again. Read needsYou with factory_status first. Resume a blocked delivery only after what blocked it has changed. Cancel only when the owner asked, or the item is no longer wanted. Answers the delivery as factory_status shows it afterwards.",
    parameters: Schema.Struct({
      delivery: DeliveryReference,
      action: Schema.Literals(["stop", "resume", "cancel"]).annotate({
        description: "stop, resume or cancel.",
      }),
    }),
    success: Schema.Unknown,
    failure: Schema.Union([FactoryMcpFailure, OrchestratorMcpFailure]),
    failureMode: "return",
    dependencies: [
      FactoryService.FactoryService,
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
    ],
  }),
);
