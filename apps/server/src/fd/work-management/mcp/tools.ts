import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  WorkMcpFailure,
  WorkNativeStatus,
  WorkPriority,
  WorkThreadMode,
} from "@t3tools/contracts/fd/work-management";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { WORK_BREAKDOWN_RULE } from "../model/itemSize.ts";
import * as WorkService from "../WorkService.ts";
import * as WorkThreads from "../WorkThreads.ts";

/**
 * The `work_*` MCP tools: how agents (and scheduled-task threads) read and update the owner's
 * Work items. Every failure is either a Work failure or a refusal the access layer raises
 * before the handler runs, so both are declared.
 */

const ItemReference = Schema.String.check(Schema.isBetweenLength(1, 2048)).annotate({
  description:
    "The item: `<sourceId>:<itemId>` from work_list or a prompt, a key such as `fd-7k3qa2`, `#123` or `PROJ-12`, or the item's URL.",
});
const SourceId = Schema.String.annotate({
  description: "Work source id, needed only when several sources could hold the item.",
});
const TargetProject = ProjectId.annotate({
  description: "Project whose Work sources to use; defaults to the calling thread's project.",
});
const ClientRequestId = Schema.String.check(Schema.isBetweenLength(1, 256)).annotate({
  description: "Stable idempotency key to reuse when retrying this call.",
});
const ExpectedRevision = Schema.String.annotate({
  description: "The item's revision from work_read; required to change the title or body.",
});
const AssigneeId =
  "The assignee id work_read shows, such as a Jira account id or a GitHub login, not a display name.";

const LabelsPatch = Schema.Struct({
  add: Schema.Array(Schema.String),
  remove: Schema.Array(Schema.String),
});
/** OpenCode has been seen serializing nested objects as JSON strings; accept and decode both. */
const LabelsPatchInput = Schema.Union([
  LabelsPatch,
  Schema.fromJsonString(LabelsPatch).annotate({
    description: "Compatibility-only JSON encoding of the labels object.",
  }),
]).annotate({ description: "Labels to add and remove: {add: [...], remove: [...]}." });
const FixVersionsPatchInput = Schema.Union([
  LabelsPatch,
  Schema.fromJsonString(LabelsPatch).annotate({
    description: "Compatibility-only JSON encoding of the fixVersions object.",
  }),
]).annotate({
  description:
    "Jira: fix versions to add and remove by name, {add: [...], remove: [...]}; only versions the project has, an unknown name is answered with them.",
});

const common = {
  success: Schema.Unknown,
  failure: Schema.Union([WorkMcpFailure, OrchestratorMcpFailure]),
  failureMode: "return" as const,
  dependencies: [
    WorkService.WorkService,
    WorkThreads.WorkThreads,
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
  ],
};

const Estimate = Schema.String.check(Schema.isBetweenLength(1, 64)).annotate({
  description: "Jira only: the original estimate, a duration such as 4h, 1d 4h or 30m.",
});

const ProposedItem = Schema.Struct({
  title: Schema.String.check(Schema.isBetweenLength(1, 512)),
  body: Schema.String.check(Schema.isMaxLength(16_000)).annotate({
    description: "What the item asks for, with its acceptance criteria.",
  }),
  type: Schema.optionalKey(
    Schema.String.check(Schema.isBetweenLength(1, 255)).annotate({
      description: "Jira only: the issue type's name, such as Story or Bug.",
    }),
  ),
  estimate: Schema.optionalKey(Estimate),
  labels: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMaxLength(32))),
  priority: Schema.optionalKey(WorkPriority),
  after: Schema.optionalKey(
    Schema.Array(Schema.Int).check(Schema.isMaxLength(30)).annotate({
      description:
        "1-based positions in items of the items this one depends on; they become its blockers.",
    }),
  ),
});

export const WorkToolkit = Toolkit.make(
  Tool.make("work_list", {
    ...common,
    description:
      "List the owner's Work items (Markdown tasks, GitHub issues, Jira issues) of a project, newest first, without bodies. Omit sourceId when the project has one source. A search that is an item's key (`PROJ-12`, `#123`, `fd-7k3qa2`) lists that item first whatever the filters. A source that cannot apply assignedTo, types or statusNames refuses the list.",
    parameters: Schema.Struct({
      projectId: Schema.optionalKey(TargetProject),
      sourceId: Schema.optionalKey(SourceId),
      statuses: Schema.optionalKey(Schema.Array(WorkNativeStatus)),
      assignee: Schema.optionalKey(Schema.Literal("me")),
      assignedTo: Schema.optionalKey(
        Schema.NullOr(Schema.String.check(Schema.isMaxLength(200))).annotate({
          description:
            "Only one person's items, by the assignee id work_read shows; null for unassigned items.",
        }),
      ),
      types: Schema.optionalKey(
        Schema.Array(Schema.String.check(Schema.isMaxLength(200)))
          .check(Schema.isMaxLength(20))
          .annotate({ description: "Only items of these issue types, such as Bug (Jira)." }),
      ),
      statusNames: Schema.optionalKey(
        Schema.Array(Schema.String.check(Schema.isMaxLength(200)))
          .check(Schema.isMaxLength(50))
          .annotate({
            description:
              "Only items in these of the tracker's own statuses, such as In Review (Jira).",
          }),
      ),
      labels: Schema.optionalKey(
        Schema.Array(Schema.String).annotate({
          description:
            "Only items that carry every label given; for items with any one of several, make one call per label.",
        }),
      ),
      parent: Schema.optionalKey(
        Schema.String.annotate({ description: "Only the children of this item, such as an epic." }),
      ),
      search: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
      cursor: Schema.optionalKey(
        Schema.String.annotate({
          description: "The nextCursor of the page before; it is null on the last page.",
        }),
      ),
      limit: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })).annotate({
          description: "Items one page lists; 50 when absent.",
        }),
      ),
    }),
  }).annotate(Tool.Readonly, true),
  Tool.make("work_read", {
    ...common,
    description:
      "Read one Work item with its description, recent comments and linked threads. The revision it returns guards title and body edits. parentSummary names its parent's key, title and status.",
    parameters: Schema.Struct({
      item: ItemReference,
      sourceId: Schema.optionalKey(SourceId),
      projectId: Schema.optionalKey(TargetProject),
      withParent: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "Also return the parent's description in parentSummary, even for a Jira parent in another project of the site.",
        }),
      ),
      withDocuments: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "Jira: also return documents, the Confluence pages the issue links to (with withParent, its parent's too). Read one with work_read_document.",
        }),
      ),
      withTransitions: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "Also return the item's status transitions. Pass it only when about to pick a Jira transition by id.",
        }),
      ),
    }),
  }).annotate(Tool.Readonly, true),
  Tool.make("work_read_document", {
    ...common,
    description:
      "Read a Confluence page a Jira item links to, as Markdown. Pass a url from work_read's documents. A truncated page continues under the next part.",
    parameters: Schema.Struct({
      item: ItemReference,
      sourceId: Schema.optionalKey(SourceId),
      projectId: Schema.optionalKey(TargetProject),
      url: Schema.String.check(Schema.isBetweenLength(1, 2048)),
      part: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })).annotate({
          description: "Which cut of a long page to read; defaults to 1.",
        }),
      ),
    }),
  }).annotate(Tool.Readonly, true),
  Tool.make("work_create", {
    ...common,
    description:
      "Create a Work item in a project's source. Give blockedBy to keep it from starting until other items are done. Writing items for Factory: see factory_guide.",
    parameters: Schema.Struct({
      projectId: Schema.optionalKey(TargetProject),
      sourceId: Schema.optionalKey(SourceId),
      title: Schema.String.check(Schema.isBetweenLength(1, 512)),
      body: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_000))),
      priority: Schema.optionalKey(WorkPriority),
      labels: Schema.optionalKey(Schema.Array(Schema.String)),
      assignee: Schema.optionalKey(Schema.String.annotate({ description: AssigneeId })),
      parent: Schema.optionalKey(Schema.String),
      type: Schema.optionalKey(
        Schema.String.check(Schema.isBetweenLength(1, 255)).annotate({
          description:
            "Jira only: the issue type's name, such as Epic or Bug. A wrong name is answered with the names it accepts.",
        }),
      ),
      estimate: Schema.optionalKey(Estimate),
      blockedBy: Schema.optionalKey(
        Schema.Array(Schema.String).check(Schema.isMaxLength(50)).annotate({
          description: "Ids of the items that must be done first, such as fd-7k3qa2.",
        }),
      ),
      clientRequestId: Schema.optionalKey(ClientRequestId),
    }),
  }),
  Tool.make("work_update", {
    ...common,
    description:
      "Change a Work item's title, body, priority, labels, fix versions, assignee, parent or blockers. Title and body edits need expectedRevision; a stale one fails with the current item.",
    parameters: Schema.Struct({
      item: ItemReference,
      sourceId: Schema.optionalKey(SourceId),
      projectId: Schema.optionalKey(TargetProject),
      expectedRevision: Schema.optionalKey(ExpectedRevision),
      title: Schema.optionalKey(Schema.String.check(Schema.isBetweenLength(1, 512))),
      body: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_000))),
      priority: Schema.optionalKey(Schema.NullOr(WorkPriority)),
      labels: Schema.optionalKey(LabelsPatchInput),
      fixVersions: Schema.optionalKey(FixVersionsPatchInput),
      assignee: Schema.optionalKey(
        Schema.NullOr(Schema.String).annotate({
          description: `${AssigneeId} null clears the assignee.`,
        }),
      ),
      parent: Schema.optionalKey(Schema.NullOr(Schema.String)),
      blockedBy: Schema.optionalKey(
        Schema.Array(Schema.String).annotate({
          description:
            "Ids of the items that must be done first. The list replaces the item's blockers and an empty list clears them; to add one, pass the existing blockers as work_read shows them with the new one.",
        }),
      ),
    }),
  }).annotate(Tool.Idempotent, true),
  Tool.make("work_set_status", {
    ...common,
    description:
      "Set a Work item's status (todo, in_progress, done, cancelled), or apply a Jira transition by id. When a status maps to several transitions the candidates are returned to choose from.",
    parameters: Schema.Struct({
      item: ItemReference,
      sourceId: Schema.optionalKey(SourceId),
      projectId: Schema.optionalKey(TargetProject),
      status: Schema.optionalKey(WorkNativeStatus),
      transitionId: Schema.optionalKey(
        Schema.String.annotate({
          description: "A Jira transition's id, as work_read lists them with withTransitions.",
        }),
      ),
      expectedRevision: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "Optional: the item's revision from work_read. When given, a revision that is no longer current fails with the current item instead of changing the status.",
        }),
      ),
    }),
  }).annotate(Tool.Idempotent, true),
  Tool.make("work_comment", {
    ...common,
    description:
      "Add a comment to a Work item (a Notes entry for Markdown tasks). Comments are signed as posted by you via Foredeck.",
    parameters: Schema.Struct({
      item: ItemReference,
      sourceId: Schema.optionalKey(SourceId),
      projectId: Schema.optionalKey(TargetProject),
      body: Schema.String.check(Schema.isBetweenLength(1, 4_000)),
      clientRequestId: Schema.optionalKey(ClientRequestId),
    }),
  }),
  Tool.make("work_link_thread", {
    ...common,
    description:
      "Link a thread to a Work item, or unlink it. Omit threadId for your own thread. Linking is idempotent.",
    parameters: Schema.Struct({
      item: ItemReference,
      sourceId: Schema.optionalKey(SourceId),
      projectId: Schema.optionalKey(TargetProject),
      threadId: Schema.optionalKey(ThreadId),
      action: Schema.Literals(["link", "unlink"]),
    }),
  }).annotate(Tool.Idempotent, true),
  Tool.make("work_propose_items", {
    ...common,
    description: `Propose Work items for the owner to review in this thread instead of creating them: they edit the list and create the ones they choose. Use it when planning several items, such as an epic's tickets. ${WORK_BREAKDOWN_RULE} Creates nothing; a second call replaces the proposed items not created yet. After calling it, end your turn and do not create these items yourself.`,
    parameters: Schema.Struct({
      items: Schema.Array(ProposedItem).check(Schema.isBetweenLength(1, 30)),
      parent: Schema.optionalKey(
        Schema.String.annotate({
          description: "Id of the item every created item belongs under, such as an epic.",
        }),
      ),
      sourceId: Schema.optionalKey(SourceId),
      projectId: Schema.optionalKey(TargetProject),
      note: Schema.optionalKey(
        Schema.String.check(Schema.isMaxLength(4_000)).annotate({
          description: "A short note to the owner about the list as a whole.",
        }),
      ),
    }),
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("work_start_thread", {
    ...common,
    description:
      "Start an agent thread from a Work item, in your own runtime and interaction modes. Modes: implement (default), plan, scope, or breakdown (proposes child items for the owner; creates nothing, runs in the project checkout). An open linked thread is returned instead of a second one unless force is true.",
    parameters: Schema.Struct({
      item: ItemReference,
      sourceId: Schema.optionalKey(SourceId),
      projectId: Schema.optionalKey(TargetProject),
      mode: Schema.optionalKey(WorkThreadMode),
      workspace: Schema.optionalKey(
        Schema.Literals(["root", "worktree"]).annotate({
          description:
            "root starts the thread in the project checkout, worktree in a new worktree. Left out, it follows the project's default for new threads (a project with several repositories uses the project checkout). A breakdown thread always runs in the project checkout.",
        }),
      ),
      branch: Schema.optionalKey(
        Schema.String.check(Schema.isBetweenLength(1, 200)).annotate({
          description:
            'Name of the worktree\'s branch. Read only with workspace set to "worktree"; otherwise it is ignored. Left out, the branch is named from the item.',
        }),
      ),
      prompt: Schema.optionalKey(
        Schema.String.check(Schema.isMaxLength(8_000)).annotate({
          description:
            "Extra instructions added after the item's own prompt. The thread already gets the item's title, description and recent comments, so do not repeat them here.",
        }),
      ),
      force: Schema.optionalKey(Schema.Boolean),
    }),
  }),
);
