import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WORK_JIRA_MOVE_MOMENTS,
  workJiraMoveStatus,
  type WorkItemRef,
  type WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import type { WorkActor } from "./authority.ts";
import type { WorkDomainError, WorkUnavailable } from "./errors.ts";
import { isClosed } from "./model/status.ts";
import type * as WorkItemResultStore from "./persistence/WorkItemResultStore.ts";
import type * as WorkLinkStore from "./persistence/WorkLinkStore.ts";
import type * as WorkSourceStore from "./persistence/WorkSourceStore.ts";
import type { WorkSourceItemDetail } from "./sources/WorkSourceAdapter.ts";
import type { ResolvedSource } from "./WorkService.ts";

/**
 * Work moves a Jira issue to a status its source names, when work starts or a pull request opens,
 * under this actor. A merge's move is the close's, under `CLOSE_ACTOR`.
 */
const STATUS_MOVE_ACTOR: WorkActor = {
  id: "work:status-move",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "Work",
};

/** Whether a status move happened, or why not. A skipped move is never retried. */
export type StatusMove =
  | { readonly moved: true }
  | { readonly moved: false; readonly reason: string };

const errorText = (error: unknown): string =>
  typeof error === "object" &&
  error !== null &&
  "message" in error &&
  typeof error.message === "string"
    ? error.message
    : "the request failed.";

const sameStatusName = (left: string, right: string) =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

/**
 * The status moves a Jira source names: when work starts, when a pull request opens and, through
 * the service's close, when one merges. Built over the service's own stores and source reads.
 */
export const makeWorkStatusMoves = (deps: {
  readonly results: WorkItemResultStore.WorkItemResultStore["Service"];
  readonly links: WorkLinkStore.WorkLinkStore["Service"];
  readonly sources: WorkSourceStore.WorkSourceStore["Service"];
  readonly projections: ProjectionStore.ProjectionStoreV2["Service"];
  /** Runs a source call, recording what it said about the source's reachability. */
  readonly observed: <A>(
    sourceId: WorkSourceId,
    effect: Effect.Effect<A, WorkDomainError>,
  ) => Effect.Effect<A, WorkDomainError>;
  readonly resolveStored: (
    stored: WorkSourceStore.StoredWorkSource,
    interactive: boolean,
  ) => Effect.Effect<ResolvedSource, WorkDomainError>;
  readonly sourceChanged: (sourceId: WorkSourceId) => Effect.Effect<void>;
  readonly notifyChanged: Effect.Effect<void>;
  readonly storeFailure: (error: unknown) => WorkUnavailable;
}) => {
  const {
    results,
    links,
    sources,
    projections,
    observed,
    resolveStored,
    sourceChanged,
    notifyChanged,
    storeFailure,
  } = deps;

  /**
   * Moves an item through the one transition to a status named `target` (without case), only while
   * it is in `expected`, the status Work last left or read at the start; one in `target` counts as
   * moved. No such transition, several, or one needing fields moves nothing. Never fails: the
   * reason is logged and returned. `item` is a read of the item just made, when there is one.
   */
  const moveToNamedStatus = Effect.fn("WorkService.moveToNamedStatus")(
    function* (input: {
      readonly source: ResolvedSource;
      readonly ref: WorkItemRef;
      readonly target: string;
      readonly expected: string | null | undefined;
      readonly actor: WorkActor;
      readonly item?: WorkSourceItemDetail;
    }) {
      const { adapter, runtime } = input.source;
      const { ref, target } = input;
      const item = input.item ?? (yield* observed(ref.sourceId, adapter.get(runtime, ref.itemId)));
      const current = item.nativeStatus?.name;
      const remember = (statusName: string | null) =>
        results
          .putStatusMove({ sourceId: ref.sourceId, itemId: ref.itemId, statusName })
          .pipe(Effect.mapError(storeFailure));
      if (current !== undefined && sameStatusName(current, target)) {
        yield* remember(current);
        return { moved: true } satisfies StatusMove;
      }
      if (
        input.expected !== null &&
        input.expected !== undefined &&
        (current === undefined || !sameStatusName(current, input.expected))
      ) {
        return {
          moved: false,
          reason: `It is in ${current ?? "another status"}, not ${input.expected} where Work left it, so Work left it there.`,
        } satisfies StatusMove;
      }
      const candidates = item.transitions.filter((transition) =>
        sameStatusName(transition.toName, target),
      );
      const [transition] = candidates;
      if (transition === undefined) {
        return {
          moved: false,
          reason: `No Jira transition leads from ${current ?? "its status"} to ${target}.`,
        } satisfies StatusMove;
      }
      if (candidates.length > 1) {
        return {
          moved: false,
          reason: `Several Jira transitions lead to ${target}; move it in Jira.`,
        } satisfies StatusMove;
      }
      if (transition.requiresFields) {
        return {
          moved: false,
          reason: `The ${transition.name} transition needs fields Work cannot fill; move it in Jira.`,
        } satisfies StatusMove;
      }
      const updated = yield* observed(
        ref.sourceId,
        adapter.setStatus(
          runtime,
          { ref, transitionId: transition.id, expectedRevision: item.revision },
          input.actor,
        ),
      );
      yield* remember(updated.nativeStatus?.name ?? transition.toName);
      yield* sourceChanged(ref.sourceId);
      return { moved: true } satisfies StatusMove;
    },
    (effect, input) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.succeed({
                moved: false,
                reason: `Jira could not move it to ${input.target}: ${errorText(Cause.squash(cause))}`,
              } satisfies StatusMove),
        ),
        Effect.tap((move) =>
          move.moved
            ? Effect.void
            : Effect.logWarning("work skipped a status move", { reason: move.reason }),
        ),
        Effect.annotateLogs({ itemId: input.ref.itemId, status: input.target }),
      ),
  );

  /** Records a skipped move on the item's held result, when one waits. */
  const noteSkipped = (ref: WorkItemRef, move: StatusMove) =>
    move.moved
      ? Effect.void
      : results.noteStatusMoveSkipped(ref.sourceId, ref.itemId, move.reason).pipe(
          Effect.andThen(notifyChanged),
          Effect.catchCause((cause) => Effect.logWarning("work could not record a skip", cause)),
        );

  const pullRequestOpened = Effect.fn("WorkService.pullRequestOpened")(
    function* (threadId: ThreadId) {
      const shell = yield* projections.getThreadShell(threadId);
      // The newest open one: a thread's older pull request is not asked about again.
      const opened = (shell?.pullRequests ?? [])
        .filter(
          (link) =>
            link.source !== "stack" &&
            link.source !== "stack-dismissed" &&
            (link.snapshot === null || link.snapshot.state === "open"),
        )
        .toSorted((left, right) => Date.parse(left.linkedAt) - Date.parse(right.linkedAt))
        .at(-1);
      if (opened === undefined) return;
      const key = `${opened.host}/${opened.repository}#${opened.number}`;
      // Only a thread started on an item works on it; a link made by hand only points at it.
      const started = (yield* links.listByThread(threadId)).filter(
        (link) => link.source === "started",
      );
      for (const link of started) {
        const stored = Option.getOrUndefined(yield* sources.get(link.sourceId));
        if (stored?.state !== "active") continue;
        const target = workJiraMoveStatus(stored.config, "pullRequestStatus");
        if (target === undefined) continue;
        const ref = { sourceId: link.sourceId, itemId: link.itemId };
        const before = Option.getOrUndefined(
          yield* results.getStatusMove(ref.sourceId, ref.itemId),
        );
        if (before?.pullRequest === key) continue;
        // Claimed before the move: once per item and pull request, whatever the move does.
        yield* results.putStatusMove({ ...ref, pullRequest: key });
        const move = yield* moveToNamedStatus({
          source: yield* resolveStored(stored, false),
          ref,
          target,
          expected: before?.statusName,
          actor: STATUS_MOVE_ACTOR,
        });
        yield* noteSkipped(ref, move);
      }
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("work could not answer a thread's pull request", cause),
    ),
  );

  /**
   * Records the Jira status read as work starts, which a later move must still find, and moves the
   * issue to the status its source names for a start. Never back from a later moment's status: a
   * delivery launches threads after its pull request opened.
   */
  const startJiraItem = Effect.fn("WorkService.startJiraItem")(
    function* (source: ResolvedSource, ref: WorkItemRef) {
      const { stored, adapter, runtime } = source;
      if (
        !WORK_JIRA_MOVE_MOMENTS.some(
          (moment) => workJiraMoveStatus(stored.config, moment) !== undefined,
        )
      ) {
        return false;
      }
      const item = yield* observed(ref.sourceId, adapter.get(runtime, ref.itemId));
      const current = item.nativeStatus?.name ?? null;
      yield* results
        .putStatusMove({ sourceId: ref.sourceId, itemId: ref.itemId, statusName: current })
        .pipe(Effect.mapError(storeFailure));
      const target = workJiraMoveStatus(stored.config, "startStatus");
      if (target === undefined || isClosed(item.status)) return false;
      const later = [
        workJiraMoveStatus(stored.config, "pullRequestStatus"),
        workJiraMoveStatus(stored.config, "mergeStatus"),
      ];
      if (
        current !== null &&
        later.some((status) => status !== undefined && sameStatusName(status, current))
      ) {
        return false;
      }
      if (current !== null && sameStatusName(current, target)) return false;
      const move = yield* moveToNamedStatus({
        source,
        ref,
        target,
        expected: current,
        actor: STATUS_MOVE_ACTOR,
        item,
      });
      return move.moved;
    },
    (effect) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("work item start status move skipped", cause).pipe(
                Effect.as(false),
              ),
        ),
      ),
  );

  return { moveToNamedStatus, noteSkipped, pullRequestOpened, startJiraItem };
};
