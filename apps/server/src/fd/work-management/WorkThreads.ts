import { AuthOrchestrationOperateScope, AuthWorkReadScope } from "@t3tools/contracts/auth";
import { type ProjectId, CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ProviderInteractionMode, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  type WorkItemRef,
  type WorkItemSummary,
  type WorkStartThreadInput,
  type WorkStartThreadResult,
  type WorkThreadMode,
  type WorkWorkspaceStrategy,
  workSourceItemTemplate,
} from "@t3tools/contracts/fd/work-management";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { RepositorySet } from "../multirepo/index.ts";
import { firstProjectSelection, projectAllowsSelection } from "../project-providers/index.ts";
import { requireGrants, type WorkActor } from "./authority.ts";
import { type WorkDomainError, WorkInvalid, WorkModelMissing, WorkUnavailable } from "./errors.ts";
import { renderWorkPrompt, workBranchName, workThreadTitle } from "./model/prompt.ts";
import { workItemLinkScope } from "./model/scope.ts";
import * as WorkLinkStore from "./persistence/WorkLinkStore.ts";
import * as WorkService from "./WorkService.ts";

/**
 * A thread start as every transport hands it over. The WebSocket client names its surface; the
 * MCP path passes `mcp` with the caller-ceilinged modes and the caller's model as authoritative.
 */
export interface WorkThreadStart {
  readonly ref: WorkItemRef;
  readonly threadId?: ThreadId | undefined;
  readonly creationSource: WorkStartThreadInput["creationSource"] | "mcp";
  readonly mode: WorkThreadMode;
  readonly workspaceStrategy?: WorkWorkspaceStrategy | undefined;
  readonly modelSelection?: ModelSelection | undefined;
  /** A model to use when neither the input nor the project names one (the MCP caller's). */
  readonly fallbackModelSelection?: ModelSelection | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly prompt?: string | undefined;
  readonly force: boolean;
}

/**
 * Where an implement or plan thread's new worktree starts in a project's checkout, declared by
 * a feature composed above Work (Factory's branch settings), so a thread starts where a delivery
 * of the item would: an item with a parent on its parent's branch, whose parents `read` reads.
 * Without one, the checkout's `HEAD`. A refusal's message reaches the caller.
 */
export class WorkStartBase extends Context.Reference<
  (input: {
    readonly projectId: ProjectId;
    readonly workspaceRoot: string;
    readonly item: Pick<WorkItemSummary, "ref" | "kind" | "key" | "title" | "parent">;
    readonly read: (
      ref: WorkItemRef,
    ) => Effect.Effect<
      Pick<WorkItemSummary, "ref" | "kind" | "key" | "title" | "parent">,
      { readonly _tag: string }
    >;
  }) => Effect.Effect<string, { readonly message: string }>
>("t3/fd/work-management/WorkThreads/WorkStartBase", {
  defaultValue: () => () => Effect.succeed("HEAD"),
}) {}

/**
 * Starts an agent thread from a Work item. Starts per canonical item are serialized and the link
 * row is written first, reserving it while the launch runs; a launch ending without a thread
 * removes it. An open earlier thread is returned instead unless the caller forces a new one.
 */
export class WorkThreads extends Context.Service<
  WorkThreads,
  {
    readonly start: (
      actor: WorkActor,
      input: WorkThreadStart,
    ) => Effect.Effect<WorkStartThreadResult, WorkDomainError>;
  }
>()("t3/fd/work-management/WorkThreads") {}

const make = Effect.gen(function* () {
  const work = yield* WorkService.WorkService;
  const links = yield* WorkLinkStore.WorkLinkStore;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const crypto = yield* SecureRandom.SecureRandom;
  const startBase = yield* WorkStartBase;

  // One server owns a T3 home, so an in-process lock per item is enough. Locks are tiny and
  // bounded by the items ever started in this process.
  const locks = new Map<string, Semaphore.Semaphore>();
  const withItemLock =
    (ref: WorkItemRef) =>
    <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
      Effect.suspend(() => {
        const key = `${ref.sourceId}\0${ref.itemId}`;
        let lock = locks.get(key);
        if (lock === undefined) {
          lock = Semaphore.makeUnsafe(1);
          locks.set(key, lock);
        }
        return lock.withPermits(1)(effect);
      });

  const storeFailure = (cause: unknown) =>
    new WorkUnavailable({ detail: "Work storage is unavailable.", cause });
  const threadReadFailure = (cause: unknown) =>
    new WorkUnavailable({ detail: "Thread state could not be read.", cause });

  /**
   * An open thread a Work start launched for the item, after dropping links whose launch died
   * before creating it. A thread linked by hand, by an agent, or launched by another feature
   * (a Factory stage) is not a start of this item: starting launches its own thread.
   */
  const openLinkedThread = Effect.fn("WorkThreads.openLinkedThread")(function* (ref: WorkItemRef) {
    const rows = yield* links
      .listByItem(ref.sourceId, ref.itemId)
      .pipe(Effect.mapError(storeFailure));
    for (const link of rows) {
      const started = link.source === "started" && link.origin === null;
      // A reservation is released only once its thread exists or its link is gone, so it is
      // checked before the thread.
      if (yield* work.isLaunching(link.threadId)) {
        if (started) return link.threadId;
        continue;
      }
      const shell = yield* projections
        .getThreadShell(link.threadId)
        .pipe(Effect.mapError(threadReadFailure));
      if (shell === null) {
        // No launch holds it and no thread exists: a launch that died with the process.
        yield* links
          .unlink(link.sourceId, link.itemId, link.threadId)
          .pipe(Effect.mapError(storeFailure));
        continue;
      }
      if (
        started &&
        shell.deletedAt === null &&
        shell.settledAt === null &&
        shell.archivedAt === null
      ) {
        return link.threadId;
      }
    }
    return undefined;
  });

  /** Drops a reservation whose launch ended without creating its thread. */
  const releaseUnlaunched = (ref: WorkItemRef, threadId: ThreadId) =>
    projections.getThreadShell(threadId).pipe(
      Effect.flatMap((shell) =>
        shell === null ? links.unlink(ref.sourceId, ref.itemId, threadId) : Effect.void,
      ),
      // Left for the sweep when it cannot be decided now; nothing reserves it any more.
      Effect.catchCause((cause) => Effect.logWarning("work launch reservation left", cause)),
    );

  const start: WorkThreads["Service"]["start"] = (actor, input) =>
    requireGrants(actor, [AuthWorkReadScope, AuthOrchestrationOperateScope]).pipe(
      Effect.andThen(work.canonicalRef(input.ref)),
      Effect.flatMap((ref) => startItem(actor, { ...input, ref }).pipe(withItemLock(ref))),
    );

  const startItem = Effect.fn("WorkThreads.startItem")(function* (
    actor: WorkActor,
    input: WorkThreadStart,
  ) {
    const source = yield* work.resolveSource(input.ref.sourceId, { interactive: true });
    const { stored, adapter, runtime } = source;
    const item = yield* adapter.get(runtime, input.ref.itemId);

    if (!input.force) {
      const open = yield* openLinkedThread(input.ref);
      if (open !== undefined) return { threadId: open, resumed: true };
    }

    const project = Option.getOrUndefined(
      yield* projects
        .get(stored.projectId)
        .pipe(
          Effect.mapError(
            (cause) => new WorkUnavailable({ detail: "The project could not be read.", cause }),
          ),
        ),
    );
    if (project === undefined) {
      return yield* new WorkInvalid({
        detail: "The project is not available on this environment.",
      });
    }
    const resolved = resolveProjectSettings(
      yield* settings.getSettings.pipe(
        Effect.mapError(
          (cause) => new WorkUnavailable({ detail: "Settings could not be read.", cause }),
        ),
      ),
      project.projectId,
      project,
    ).settings;

    const requested = input.workspaceStrategy;
    // A Break down thread changes no file, so it never needs a checkout of its own.
    const worktree =
      input.mode === "breakdown"
        ? false
        : requested !== undefined
          ? requested.type === "worktree"
          : !RepositorySet.isMultiRepo(project.repositories) &&
            resolved.defaultThreadEnvMode === "worktree";
    // Implement and plan threads start where a delivery of the item would; others from HEAD.
    const baseRef =
      worktree && (input.mode === "implement" || input.mode === "plan")
        ? yield* startBase({
            projectId: project.projectId,
            workspaceRoot: project.workspaceRoot,
            item,
            read: (ref) => adapter.get(runtime, ref.itemId),
          }).pipe(Effect.mapError((error) => new WorkInvalid({ detail: error.message })))
        : "HEAD";
    const workspaceStrategy: ThreadLaunch.ThreadLaunchWorkspaceStrategy = worktree
      ? {
          type: "worktree",
          baseRef,
          branch:
            requested?.type === "worktree" && requested.branch !== undefined
              ? requested.branch
              : workBranchName(item),
          startFromOrigin: false,
        }
      : { type: "root" };
    if (workspaceStrategy.type === "worktree") {
      yield* launches
        .checkWorktreeBase({ projectId: project.projectId, workspaceStrategy })
        .pipe(Effect.mapError((error) => new WorkInvalid({ detail: error.message })));
    }

    // Owner decision: no model named anywhere refuses the start; nothing picks a provider for it.
    // A chosen model the project keeps out is refused; a fallback it keeps out is skipped.
    if (
      input.modelSelection !== undefined &&
      !projectAllowsSelection(resolved, project.projectId, input.modelSelection)
    ) {
      return yield* new WorkInvalid({
        detail: `Provider ${input.modelSelection.instanceId} is turned off for this project. Choose another model, or turn the provider on for the project in Settings → Providers.`,
      });
    }
    const modelSelection =
      input.modelSelection ??
      firstProjectSelection(
        resolved,
        project.projectId,
        resolved.defaultModelSelection,
        input.fallbackModelSelection,
      );
    if (modelSelection === undefined) {
      return yield* new WorkModelMissing();
    }

    // A sibling whose project cannot be read is left out.
    const siblings = runtime.repositories ?? [];
    const repositories =
      input.mode === "breakdown" && siblings.length > 1
        ? (yield* Effect.forEach(siblings, (repository) =>
            (repository.projectId === project.projectId
              ? Effect.succeedSome(project)
              : projects.get(repository.projectId).pipe(Effect.orElseSucceed(Option.none))
            ).pipe(
              Effect.map(
                Option.map((row) => ({ label: repository.label, projectTitle: row.title })),
              ),
            ),
          )).flatMap((line) => (Option.isSome(line) ? [line.value] : []))
        : undefined;

    const threadId = input.threadId ?? ThreadId.make(yield* crypto.uuidV4());
    const commandId = CommandId.make(
      `work-start:${input.ref.sourceId}:${input.ref.itemId}:${threadId}`,
    );
    const scope = workItemLinkScope(item);

    // Written first so a concurrent start (after this lock) or a crash both see the attempt,
    // and reserved until the launch ends so the link sweep never takes a slow launch for a
    // dead one. Whatever ends the launch without a thread (a failure, a defect, the caller
    // going away) removes the link, so a retry never resumes a thread that does not exist.
    const reserve = links
      .link({
        sourceId: input.ref.sourceId,
        itemId: input.ref.itemId,
        threadId,
        source: "started",
        snapshot: {
          key: item.key,
          title: item.title,
          status: item.status,
          url: item.url,
          revision: item.revision,
          mode: input.mode,
          autoStarted: false,
          ...scope,
        },
      })
      .pipe(Effect.mapError(storeFailure));

    const launch = launches
      .launch({
        commandId,
        threadId,
        projectId: project.projectId,
        title: workThreadTitle(item),
        modelSelection,
        runtimeMode: input.runtimeMode ?? resolved.defaultRuntimeMode,
        interactionMode: input.interactionMode ?? "default",
        workspaceStrategy,
        createdBy: actor.id.startsWith("session:") ? "user" : "agent",
        creationSource: input.creationSource,
        initialMessage: {
          messageId: MessageId.make(`work-start-message:${threadId}`),
          text: renderWorkPrompt({
            item,
            mode: input.mode,
            directory: stored.config.kind === "markdown" ? stored.config.directory : undefined,
            extra: input.prompt,
            repositories,
            itemTemplate: workSourceItemTemplate(stored.config),
          }),
          attachments: [],
        },
      })
      .pipe(
        Effect.mapError((error) =>
          error._tag === "ThreadManagementProviderInstanceDisabledError"
            ? new WorkInvalid({ detail: error.message })
            : new WorkUnavailable({ detail: error.message, cause: error }),
        ),
      );

    const launched = yield* Effect.uninterruptibleMask((restore) =>
      work.reserveLaunch(threadId).pipe(
        Effect.andThen(reserve),
        Effect.andThen(restore(launch)),
        Effect.onError(() => releaseUnlaunched(input.ref, threadId)),
        Effect.scoped,
      ),
    );

    if (!launched.resumed) {
      yield* work.autoStartItem({
        actor,
        source,
        ref: input.ref,
        threadId,
        item,
        mode: input.mode,
      });
    }

    // A new thread is the person's or an agent's answer to whatever result waited on the item.
    // Its own first run may have ended already; the result that left is not an earlier one.
    if (!launched.resumed) {
      yield* work
        .clearResult(input.ref, { startedThread: launched.threadId })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("work could not drop an item's held result", cause),
          ),
        );
    }

    // The link changed, and a Markdown item may have moved to in progress.
    yield* work.sourceChanged(input.ref.sourceId);
    return { threadId: launched.threadId, resumed: launched.resumed };
  });

  return WorkThreads.of({ start });
});

export const layer = Layer.effect(WorkThreads, make);
