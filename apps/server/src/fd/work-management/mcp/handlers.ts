import { OrchestratorMcpFailure, type ProjectId, type ThreadId } from "@t3tools/contracts";
import {
  WorkItemId,
  type WorkItemParent,
  type WorkItemRef,
  workItemScopeChanged,
  workItemWaiting,
  type WorkLinkThreadState,
  WorkMcpFailure,
  WorkSourceId,
  type WorkThreadLink,
} from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import {
  type Caller,
  loadCaller,
  resolveProjectId,
  unavailable,
} from "../../../mcp/threadAccess.ts";
import type { WorkActor } from "../authority.ts";
import { toWorkError, type WorkDomainError } from "../errors.ts";
import {
  AGENT_BODY_MAX_CHARS,
  AGENT_COMMENT_MAX_CHARS,
  AGENT_COMMENTS_MAX,
  truncateText,
} from "../model/bounds.ts";
import { findLocalPath, localPathMessage } from "../model/localPath.ts";
import * as WorkService from "../WorkService.ts";
import * as WorkThreads from "../WorkThreads.ts";
import { actorFromCaller } from "./actor.ts";
import { describeSources, parseWorkItemReference, resolveWorkTarget } from "./target.ts";
import { WorkToolkit } from "./tools.ts";

const THREAD_STATE_CONCURRENCY = 8;

const decodeSourceId = Schema.decodeUnknownOption(WorkSourceId);
const decodeItemId = Schema.decodeUnknownOption(WorkItemId);

/** A Work failure as an agent sees it: a reason code and a bounded message. */
const failure = (error: WorkDomainError) => {
  const wire = toWorkError(error);
  return new WorkMcpFailure({
    code: wire.reason,
    // The tool takes no model, so the wire text's "choose one for the start" is not the agent's to do.
    message:
      error._tag === "WorkModelMissing"
        ? "The project has no default model and this client has none of its own. Ask the owner to set the project's default model."
        : wire.message,
  });
};
const invalid = (message: string) => new WorkMcpFailure({ code: "invalid_request", message });
const work = <A>(effect: Effect.Effect<A, WorkDomainError>) => Effect.mapError(effect, failure);

const optionalSourceId = (value: string | undefined) =>
  value === undefined
    ? Effect.undefined
    : Effect.fromOption(decodeSourceId(value), () => invalid(`${value} is not a Work source id.`));

const itemId = (value: string) =>
  Effect.fromOption(decodeItemId(value), () => invalid(`${value} is not a Work item id.`));
const optionalItemId = (value: string | undefined) =>
  value === undefined ? Effect.undefined : itemId(value);
const nullableItemId = (value: string | null | undefined) =>
  value === null ? Effect.succeed(null) : optionalItemId(value);
const isWorkMcpFailure = Schema.is(WorkMcpFailure);

/** The caller and the Work actor it acts as. */
const context = Effect.gen(function* () {
  const caller = yield* loadCaller();
  return { caller, actor: actorFromCaller(caller) };
});

const projectSources = Effect.fn("WorkTools.projectSources")(function* (
  actor: WorkActor,
  caller: Caller,
  projectId: ProjectId | undefined,
) {
  const service = yield* WorkService.WorkService;
  const project = yield* resolveProjectId(caller, projectId);
  const { sources } = yield* work(
    service.listSources(actor, { projectId: project, includeDisconnected: false }),
  );
  return sources;
});

/** The item an agent named, in its project unless the reference is already canonical. */
const resolveItem = Effect.fn("WorkTools.resolveItem")(function* (
  actor: WorkActor,
  caller: Caller,
  params: { readonly item: string; readonly sourceId?: string; readonly projectId?: ProjectId },
) {
  const reference = parseWorkItemReference(params.item);
  if (reference === undefined) {
    return yield* invalid(
      "Name the item as <sourceId>:<itemId>, a key such as fd-7k3qa2, #123 or PROJ-12, or its URL.",
    );
  }
  if (reference.type === "ref") return reference.ref;
  const sourceId = yield* optionalSourceId(params.sourceId);
  const resolved = resolveWorkTarget({
    reference,
    sources: yield* projectSources(actor, caller, params.projectId),
    sourceId,
  });
  return resolved.ok ? resolved.ref : yield* invalid(resolved.message);
});

/** The source to create in or list: the one named, else the project's only active source. */
const resolveSource = Effect.fn("WorkTools.resolveSource")(function* (
  actor: WorkActor,
  caller: Caller,
  params: { readonly sourceId?: string; readonly projectId?: ProjectId },
) {
  const named = yield* optionalSourceId(params.sourceId);
  if (named !== undefined) return named;
  const sources = yield* projectSources(actor, caller, params.projectId);
  if (sources.length === 1) return sources[0]!.sourceId;
  return yield* new OrchestratorMcpFailure({
    code: "target_required",
    message:
      sources.length === 0
        ? "This project has no active Work sources."
        : `Pass sourceId. Sources: ${describeSources(sources)}.`,
  });
});

/**
 * Refuses text that names an absolute path into the project's checkouts or the caller's worktree:
 * it means nothing to anyone else and shows the owner's folder layout to the tracker.
 */
const refuseLocalPaths = Effect.fn("WorkTools.refuseLocalPaths")(function* (
  caller: Caller,
  project: ProjectId | undefined,
  texts: ReadonlyArray<string | undefined>,
) {
  if (texts.every((text) => text === undefined)) return;
  const service = yield* WorkService.WorkService;
  const projectId = project ?? caller.caller?.projectId;
  const roots = [
    ...(projectId === undefined ? [] : yield* work(service.checkoutRoots(projectId))),
    caller.caller?.worktreePath,
  ];
  for (const text of texts) {
    const path = text === undefined ? undefined : findLocalPath(text, roots);
    if (path !== undefined) return yield* invalid(localPathMessage(path));
  }
});

/** What a thread linked to an item is doing now. */
const threadState = (caller: Caller, threadId: ThreadId) =>
  caller.threads.getThreadShell(threadId).pipe(
    Effect.mapError(unavailable),
    Effect.map((shell) =>
      shell === null || shell.deletedAt !== null
        ? "deleted"
        : shell.settledAt !== null
          ? "settled"
          : shell.archivedAt !== null
            ? "archived"
            : shell.pendingRuntimeRequest !== null &&
                shell.pendingRuntimeRequest.kind !== "auth_refresh"
              ? "needs-input"
              : shell.activeRunId !== null
                ? "running"
                : "idle",
    ),
  );
type ThreadState = Effect.Success<ReturnType<typeof threadState>>;

/** The state as the waiting rule shared with the clients names it. */
const ruleState = (state: ThreadState | undefined): WorkLinkThreadState =>
  state === undefined || state === "deleted" ? "missing" : state === "running" ? "working" : state;

/**
 * The links of a source's items by item id, read once for the project. Undefined when the source
 * is not one of the project's or the read fails: nothing is then said about what waits.
 */
const sourceLinks = Effect.fn("WorkTools.sourceLinks")(
  function* (
    actor: WorkActor,
    caller: Caller,
    projectId: ProjectId | undefined,
    sourceId: WorkSourceId,
  ) {
    const service = yield* WorkService.WorkService;
    const project = yield* resolveProjectId(caller, projectId);
    const { sources } = yield* service.listSources(actor, {
      projectId: project,
      includeDisconnected: false,
    });
    if (!sources.some((source) => source.sourceId === sourceId)) return undefined;
    const { links } = yield* service.listLinks(actor, { projectId: project });
    const byItem = new Map<WorkItemId, Array<WorkThreadLink>>();
    for (const link of links) {
      if (link.ref.sourceId !== sourceId) continue;
      const group = byItem.get(link.ref.itemId);
      if (group === undefined) byItem.set(link.ref.itemId, [link]);
      else group.push(link);
    }
    return byItem;
  },
  Effect.orElseSucceed(() => undefined),
);

/** The parent as `work_read` names it, with its description cut to the agent's limit. */
const parentWithDescription = Effect.fn("WorkTools.parentWithDescription")(function* (
  actor: WorkActor,
  ref: WorkItemRef,
  summary: WorkItemParent | undefined,
) {
  const service = yield* WorkService.WorkService;
  const read = yield* work(service.getItemParent(actor, { ref }));
  if (read === null) return summary;
  if ("unreadable" in read) return { ...summary, unreadable: read.unreadable };
  const description = truncateText(read.body, AGENT_BODY_MAX_CHARS);
  return {
    ...summary,
    description: description.text,
    descriptionTruncated: description.truncated || read.bodyTruncated,
    descriptionFidelity: read.bodyFidelity,
  };
});

export const toolLayer = McpToolAccess.toLayer(WorkToolkit, {
  work_list: McpToolAccess.reads((params) =>
    Effect.gen(function* () {
      const { caller, actor } = yield* context;
      const service = yield* WorkService.WorkService;
      const sourceId = yield* resolveSource(actor, caller, params);
      const parent = yield* optionalItemId(params.parent);
      const result = yield* work(
        service.listItems(actor, {
          sourceId,
          ...(parent === undefined ? {} : { parent }),
          ...(params.search === undefined ? {} : { search: params.search }),
          ...(params.statuses === undefined ? {} : { statuses: params.statuses }),
          ...(params.assignee === undefined ? {} : { assignee: params.assignee }),
          ...(params.assignedTo === undefined ? {} : { assignedTo: params.assignedTo }),
          ...(params.types === undefined ? {} : { types: params.types }),
          ...(params.statusNames === undefined ? {} : { statusNames: params.statusNames }),
          ...(params.labels === undefined ? {} : { labels: params.labels }),
          ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
          limit: params.limit ?? 50,
        }),
      );
      const links = yield* sourceLinks(actor, caller, params.projectId, sourceId);
      if (links === undefined) return { sourceId, ...result };
      const linked = result.items.flatMap((item) => links.get(item.ref.itemId) ?? []);
      const states = new Map(
        yield* Effect.forEach(
          [...new Set(linked.map((link) => link.threadId))],
          (threadId) =>
            threadState(caller, threadId).pipe(
              Effect.orElseSucceed(() => undefined),
              Effect.map((state) => [threadId, state] as const),
            ),
          { concurrency: THREAD_STATE_CONCURRENCY },
        ),
      );
      return {
        sourceId,
        ...result,
        items: result.items.map((item) => ({
          ...item,
          waiting: workItemWaiting(item, links.get(item.ref.itemId), (link) =>
            ruleState(states.get(link.threadId)),
          ),
        })),
      };
    }),
  ),
  work_read: McpToolAccess.reads((params) =>
    Effect.gen(function* () {
      const { caller, actor } = yield* context;
      const service = yield* WorkService.WorkService;
      const ref = yield* resolveItem(actor, caller, params);
      const detail = yield* work(service.getItem(actor, { ref }));
      const body = truncateText(detail.body, AGENT_BODY_MAX_CHARS);
      // The facts behind the panel's Edit and Delete are not an agent's: no tool changes a comment.
      const comments = detail.comments
        .slice(-AGENT_COMMENTS_MAX)
        .map(
          ({
            mine: _mine,
            edited: _edited,
            postedByWork: _posted,
            partial: _partial,
            ...comment
          }) => {
            const text = truncateText(comment.body, AGENT_COMMENT_MAX_CHARS);
            return { ...comment, body: text.text, truncated: text.truncated };
          },
        );
      const states = new Map(
        yield* Effect.forEach(detail.links, (link) =>
          threadState(caller, link.threadId).pipe(
            Effect.map((state) => [link.threadId, state] as const),
          ),
        ),
      );
      const links = detail.links.map((link) => ({
        threadId: link.threadId,
        source: link.source,
        linkedAt: link.linkedAt,
        state: states.get(link.threadId),
        lastRun: link.run === null ? null : { status: link.run.status, at: link.run.at },
        changedSinceStart: workItemScopeChanged(link, detail),
      }));
      const parentSummary =
        params.withParent === true && detail.parent !== null
          ? yield* parentWithDescription(actor, ref, detail.parentSummary)
          : detail.parentSummary;
      const documents =
        params.withDocuments === true
          ? yield* work(
              service.listItemDocuments(actor, { ref, withParent: params.withParent === true }),
            )
          : undefined;
      // A source that cannot list them, or fails to, leaves the field out and fails no read.
      const childTypes =
        detail.nativeType === undefined
          ? undefined
          : yield* service
              .listChildTypes(actor, { ref, type: detail.nativeType })
              .pipe(Effect.orElseSucceed(() => undefined));
      // Whether a child takes an estimate; the first type that does answers, a failure leaves it out.
      let takesEstimate = false;
      for (const type of childTypes ?? []) {
        const takes = yield* service
          .takesEstimate(actor, { sourceId: ref.sourceId, type, parent: ref.itemId })
          .pipe(Effect.orElseSucceed(() => undefined));
        if (takes === true) takesEstimate = true;
        if (takes !== false) break;
      }
      const {
        links: _links,
        capabilities,
        scopeFingerprint: _scope,
        commentsCursor: _commentsCursor,
        transitions,
        time,
        ...item
      } = detail;
      return {
        ...item,
        // Transitions cost an agent many tokens and serve only a pick by id, so they come on request.
        ...(capabilities.transitions && params.withTransitions !== true ? {} : { transitions }),
        ...(parentSummary === undefined ? {} : { parentSummary }),
        // The totals only: the logs are the person's own record, and no tool writes them.
        ...(time === undefined
          ? {}
          : {
              time: {
                originalEstimate: time.originalEstimate,
                timeSpent: time.timeSpent,
                remaining: time.remaining,
              },
            }),
        ...(documents === undefined ? {} : { documents }),
        // An agent on the terminal bridge never sees tool descriptions, so the result names the call.
        ...(documents === undefined || documents.length === 0
          ? {}
          : { readDocumentsWith: { tool: "work_read_document", arguments: ["item", "url"] } }),
        ...(childTypes === undefined || childTypes.length === 0 ? {} : { childTypes }),
        ...(takesEstimate ? { takesEstimate } : {}),
        ref: `${ref.sourceId}:${ref.itemId}`,
        body: body.text,
        bodyTruncated: body.truncated || detail.bodyTruncated,
        comments,
        commentsTruncated: detail.commentsTruncated || detail.comments.length > comments.length,
        links,
        waiting: workItemWaiting(detail, detail.links, (link) =>
          ruleState(states.get(link.threadId)),
        ),
        writableStatuses: capabilities.statuses,
        writableFields: capabilities.fields,
      };
    }),
  ),
  work_read_document: McpToolAccess.reads((params) =>
    Effect.gen(function* () {
      const { caller, actor } = yield* context;
      const service = yield* WorkService.WorkService;
      const ref = yield* resolveItem(actor, caller, params);
      return yield* work(
        service.readItemDocument(actor, { ref, url: params.url, part: params.part ?? 1 }),
      );
    }),
  ),
  work_create: McpToolAccess.writesWithCapability((params) =>
    Effect.gen(function* () {
      const { caller, actor } = yield* context;
      yield* refuseLocalPaths(caller, params.projectId, [params.body]);
      const service = yield* WorkService.WorkService;
      const sourceId = yield* resolveSource(actor, caller, params);
      const parent = yield* optionalItemId(params.parent);
      const blockedBy =
        params.blockedBy === undefined
          ? undefined
          : yield* Effect.forEach(params.blockedBy, itemId);
      const created = yield* work(
        service.createItem(actor, {
          sourceId,
          title: params.title,
          ...(params.body === undefined ? {} : { body: params.body }),
          ...(params.priority === undefined ? {} : { priority: params.priority }),
          ...(params.labels === undefined ? {} : { labels: params.labels }),
          ...(params.assignee === undefined ? {} : { assignee: params.assignee }),
          ...(parent === undefined ? {} : { parent }),
          ...(params.type === undefined ? {} : { type: params.type }),
          ...(params.estimate === undefined ? {} : { estimate: params.estimate }),
          ...(blockedBy === undefined ? {} : { blockedBy }),
          ...(params.clientRequestId === undefined
            ? {}
            : { clientRequestId: `${caller.scope.requestNamespace}:${params.clientRequestId}` }),
        }),
      );
      // A source that cannot create with blockers, or failed to set some, leaves them off; they
      // are set right after, and a failure then is answered with the created item.
      const set = new Set(created.blockedBy.map((id) => id.toUpperCase()));
      if (blockedBy === undefined || blockedBy.every((id) => set.has(id.toUpperCase()))) {
        return created;
      }
      return yield* service
        .updateItem(actor, { ref: created.ref, blockedBy })
        .pipe(
          Effect.catch((error) =>
            Effect.succeed({ ...created, blockersNotSet: true, message: failure(error).message }),
          ),
        );
    }),
  ),
  work_update: McpToolAccess.writesWithCapability((params) =>
    Effect.gen(function* () {
      const { caller, actor } = yield* context;
      yield* refuseLocalPaths(caller, params.projectId, [params.body]);
      const service = yield* WorkService.WorkService;
      const ref = yield* resolveItem(actor, caller, params);
      const parent = yield* nullableItemId(params.parent);
      const blockedBy =
        params.blockedBy === undefined
          ? undefined
          : yield* Effect.forEach(params.blockedBy, itemId);
      // work_read shows an agent at most AGENT_BODY_MAX_CHARS, so a longer body saved back would
      // lose what it never saw.
      if (params.body !== undefined) {
        const current = yield* work(service.getItem(actor, { ref }));
        if (current.bodyTruncated || current.body.length > AGENT_BODY_MAX_CHARS) {
          return yield* new WorkMcpFailure({
            code: "unsupported",
            message: `This item's body is longer than the ${AGENT_BODY_MAX_CHARS} characters work_read shows, so it cannot be replaced here. Ask the owner to edit it in its source, or record your change with work_comment.`,
          });
        }
      }
      return yield* work(
        service.updateItem(actor, {
          ref,
          ...(params.expectedRevision === undefined
            ? {}
            : { expectedRevision: params.expectedRevision }),
          ...(params.title === undefined ? {} : { title: params.title }),
          ...(params.body === undefined ? {} : { body: params.body }),
          ...(params.priority === undefined ? {} : { priority: params.priority }),
          ...(params.labels === undefined ? {} : { labels: params.labels }),
          ...(params.fixVersions === undefined ? {} : { fixVersions: params.fixVersions }),
          ...(params.assignee === undefined ? {} : { assignee: params.assignee }),
          ...(parent === undefined ? {} : { parent }),
          ...(blockedBy === undefined ? {} : { blockedBy }),
        }),
      );
    }),
  ),
  work_set_status: McpToolAccess.writesWithCapability((params) =>
    Effect.gen(function* () {
      const { caller, actor } = yield* context;
      const service = yield* WorkService.WorkService;
      if ((params.status === undefined) === (params.transitionId === undefined)) {
        return yield* invalid("Give exactly one of status or transitionId.");
      }
      const ref = yield* resolveItem(actor, caller, params);
      return yield* service
        .setStatus(actor, {
          ref,
          ...(params.status === undefined ? {} : { status: params.status }),
          ...(params.transitionId === undefined ? {} : { transitionId: params.transitionId }),
          ...(params.expectedRevision === undefined
            ? {}
            : { expectedRevision: params.expectedRevision }),
        })
        .pipe(
          Effect.map((item) => ({
            status: item.status,
            nativeStatus: item.nativeStatus,
            revision: item.revision,
          })),
          // An ambiguous status is answered with its choices instead of a second failure.
          Effect.catchTags({
            WorkConflict: (conflict) =>
              conflict.candidates === undefined
                ? Effect.fail(failure(conflict))
                : Effect.succeed({
                    applied: false,
                    message: conflict.message,
                    candidates: conflict.candidates,
                  }),
          }),
          Effect.mapError((error) => (isWorkMcpFailure(error) ? error : failure(error))),
        );
    }),
  ),
  work_comment: McpToolAccess.writesWithCapability((params) =>
    Effect.gen(function* () {
      const { caller, actor } = yield* context;
      yield* refuseLocalPaths(caller, params.projectId, [params.body]);
      const service = yield* WorkService.WorkService;
      const ref = yield* resolveItem(actor, caller, params);
      return yield* work(
        service.addComment(actor, {
          ref,
          body: params.body,
          ...(params.clientRequestId === undefined
            ? {}
            : { clientRequestId: `${caller.scope.requestNamespace}:${params.clientRequestId}` }),
        }),
      );
    }),
  ),
  work_link_thread: McpToolAccess.writesThreads(
    (params) => [params.threadId],
    (params) =>
      Effect.gen(function* () {
        const { caller, actor } = yield* context;
        const service = yield* WorkService.WorkService;
        const threadId = params.threadId ?? caller.scope.thread?.threadId;
        if (threadId === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "target_required",
            message: "Pass threadId: this MCP client is not running inside a T3 thread.",
          });
        }
        const ref = yield* resolveItem(actor, caller, params);
        return yield* work(service.setLink(actor, { ref, threadId, action: params.action }));
      }),
  ),
  // Writes nothing to a source, so a plan-mode thread may propose; the list belongs to a thread.
  work_propose_items: McpToolAccess.readsAsCaller((params) =>
    Effect.gen(function* () {
      const { caller, actor } = yield* context;
      const service = yield* WorkService.WorkService;
      const threadId = caller.scope.thread?.threadId;
      if (threadId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "target_required",
          message: "Only an agent inside a T3 thread can propose Work items.",
        });
      }
      yield* refuseLocalPaths(
        caller,
        params.projectId,
        params.items.map((item) => item.body),
      );
      const sourceId = yield* resolveSource(actor, caller, params);
      const parent = yield* optionalItemId(params.parent);
      const { proposal, kept } = yield* work(
        service.proposeItems(actor, {
          threadId,
          sourceId,
          parent,
          note: params.note,
          items: params.items,
        }),
      );
      return {
        proposalId: proposal.id,
        proposed: proposal.entries.length - kept,
        ...(kept === 0 ? {} : { alreadyCreated: kept }),
        message:
          "The list now waits for the owner, who edits it in this thread and creates the items they choose. End your turn now; do not create these items yourself with work_create.",
      };
    }),
  ),
  work_start_thread: McpToolAccess.startsThreads(
    () => ({}),
    (params, started) =>
      Effect.gen(function* () {
        const { caller, actor } = yield* context;
        const threads = yield* WorkThreads.WorkThreads;
        const ref = yield* resolveItem(actor, caller, params);
        return yield* work(
          threads.start(actor, {
            ref,
            creationSource: "mcp",
            mode: params.mode ?? "implement",
            ...(params.workspace === undefined
              ? {}
              : {
                  workspaceStrategy:
                    params.workspace === "root"
                      ? { type: "root" as const }
                      : {
                          type: "worktree" as const,
                          ...(params.branch === undefined ? {} : { branch: params.branch }),
                        },
                }),
            fallbackModelSelection: caller.caller?.modelSelection,
            // The caller-ceilinged modes are authoritative: thread creation is not re-checked.
            runtimeMode: started.runtimeMode,
            interactionMode: started.interactionMode,
            ...(params.prompt === undefined ? {} : { prompt: params.prompt }),
            force: params.force ?? false,
          }),
        );
      }),
    // Work threads carry no link origin, so a linked caller cannot start one here.
    { refused: "start Work threads in this environment" },
  ),
});
