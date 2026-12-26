import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BranchKeepReason, CleanupOutcome } from "@t3tools/contracts/fd/branch-hygiene";
import type { FactoryCleanupSettings } from "@t3tools/contracts/fd/factory";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { BranchHygiene, type BranchTarget } from "../branch-hygiene/index.ts";
import * as FactoryChanges from "./FactoryChanges.ts";
import * as FactorySettings from "./FactorySettings.ts";
import { parentBranchOf } from "./git/parentBranch.ts";
import {
  FactoryBranchStore,
  type BranchState,
  type StoredBranchCleanup,
} from "./persistence/FactoryBranchStore.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";

/**
 * Deletes the branches ended deliveries left, as the project's cleanup settings say, per repository
 * they spanned and no other. `BranchHygiene` judges what must stay; what could not go yet is tried
 * again at each later close-out in the project.
 */
export class FactoryBranchCleanup extends Context.Service<
  FactoryBranchCleanup,
  {
    /**
     * Notes the branches of a delivery that is done or cancelled, and of the item's earlier ones
     * once it is done, then deletes what may go. `mergedHeads` holds the head its host merged in
     * each repository, when known: '' for the project's own (see `StoredBranchCleanup`). Never
     * fails: what stays, and why, is noted and logged.
     */
    readonly ended: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
      mergedHeads: ReadonlyMap<string, string>,
    ) => Effect.Effect<void>;
  }
>()("t3/fd/factory/FactoryBranchCleanup") {}

/** Reasons no branch of Factory's own is kept for: nothing more is coming on it. */
const OWN_BRANCH: ReadonlyArray<BranchKeepReason> = ["open_thread", "pull_requests_unsupported"];

/** The repositories a delivery left its branch in, by `StoredBranchCleanup.repository`. */
const repositoriesOf = ({ state }: FactoryDeliveryStore.StoredFactoryDelivery) =>
  state.repositories?.map(({ path, baseRef }) => ({ repository: path, baseRef })) ?? [
    { repository: "", baseRef: state.baseRef },
  ];

const make = Effect.gen(function* () {
  const hygiene = yield* BranchHygiene;
  const settings = yield* FactorySettings.FactorySettings;
  const branches = yield* FactoryBranchStore;
  const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
  const changes = yield* FactoryChanges.FactoryChanges;
  const path = yield* Path.Path;

  const note = Effect.fn("FactoryBranchCleanup.note")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    mergedHeads: ReadonlyMap<string, string>,
  ) {
    const { projectId, itemRef, state } = delivery;
    const { branches: named } = yield* settings.get(projectId);
    const waiting = {
      projectId,
      sourceId: itemRef.sourceId,
      itemId: itemRef.itemId,
      local: "waiting",
      remote: "waiting",
      sha: null,
      reason: null,
    } as const;
    const ended = state.status === "cancelled" ? "cancelled" : "done";
    const ofItem = yield* deliveries.listByItem(itemRef);
    // Asked again as each of its runs ends: what was already done to a branch stays noted.
    const noted = yield* branches.listByDeliveries(ofItem.map(({ deliveryId }) => deliveryId));
    const isNoted = (deliveryId: FactoryDeliveryStore.StoredFactoryDelivery["deliveryId"]) => {
      const rows = noted.get(deliveryId) ?? [];
      return (repository: string) => rows.some((row) => row.repository === repository);
    };
    const own = isNoted(delivery.deliveryId);
    for (const { repository } of repositoriesOf(delivery)) {
      if (own(repository)) continue;
      yield* branches.put({
        ...waiting,
        repository,
        branch: state.branch,
        deliveryId: delivery.deliveryId,
        ended,
        mergedHead: mergedHeads.get(repository) ?? null,
      });
    }
    if (ended !== "done") return;
    // What the item's cancelled tries left is only its past now.
    for (const earlier of ofItem) {
      if (
        earlier.parentId !== null ||
        earlier.state.status !== "cancelled" ||
        earlier.state.branch === state.branch
      ) {
        continue;
      }
      const earlierNoted = isNoted(earlier.deliveryId);
      for (const { repository } of repositoriesOf(earlier)) {
        if (earlierNoted(repository)) continue;
        yield* branches.put({
          ...waiting,
          repository,
          branch: earlier.state.branch,
          deliveryId: earlier.deliveryId,
          ended: "cancelled",
          mergedHead: null,
        });
      }
    }
    for (const { repository, baseRef } of repositoriesOf(delivery)) {
      const parent = parentBranchOf(baseRef, named.parentBranchPattern);
      if (parent === undefined) continue;
      yield* branches.put({
        ...waiting,
        repository,
        branch: parent,
        deliveryId: null,
        ended: "done",
        mergedHead: null,
      });
    }
  });

  /** Whether a cancelled delivery's item was delivered since, and the commit its branch began at. */
  const pastOf = (cleanup: StoredBranchCleanup) =>
    deliveries.listByItem({ sourceId: cleanup.sourceId, itemId: cleanup.itemId }).pipe(
      Effect.map((all) => ({
        delivered: all.some(({ state }) => state.status === "done"),
        baseline:
          all.find(({ deliveryId }) => deliveryId === cleanup.deliveryId)?.state.baseline ?? null,
      })),
    );

  const sweep = Effect.fn("FactoryBranchCleanup.sweep")(function* (projectId: ProjectId) {
    const pending = yield* branches.listPending(projectId);
    if (pending.length === 0) return;
    const { cleanup: policy } = yield* settings.get(projectId);
    const inWorkspaces = pending.some(({ repository }) => repository !== "");
    const tracked = inWorkspaces ? yield* hygiene.repositories(projectId) : [];
    let changed = false;
    for (const repository of new Set(pending.map((cleanup) => cleanup.repository))) {
      const rows = pending.filter((cleanup) => cleanup.repository === repository);
      // Branch cleanup knows a repository by its tracked folder's name, and the project folder's
      // own, a workspace's first when it is a repository, by none.
      const found =
        repository === ""
          ? undefined
          : tracked.find(({ root }) => path.resolve(root) === path.resolve(repository));
      const name = found?.name;
      if (repository !== "" && found === undefined) {
        yield* Effect.logInfo(
          "factory left an ended delivery's branch in an untracked repository",
          {
            repository,
          },
        );
        continue;
      }
      const swept = yield* sweepIn(projectId, policy, rows, name).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("factory could not clean up a repository's branches", cause).pipe(
                Effect.annotateLogs({ repository }),
                Effect.as(false),
              ),
        ),
      );
      changed = changed || swept;
    }
    if (changed) yield* changes.announce;
  });

  /** One repository's pending cleanups; true when any changed. */
  const sweepIn = Effect.fn("FactoryBranchCleanup.sweepIn")(function* (
    projectId: ProjectId,
    policy: FactoryCleanupSettings,
    pending: ReadonlyArray<StoredBranchCleanup>,
    repository: string | undefined,
  ) {
    const tips = yield* hygiene.tips({
      projectId,
      repository,
      names: pending.map(({ branch }) => branch),
    });
    const asked: Array<{
      readonly target: BranchTarget;
      readonly confirmed: ReadonlyArray<BranchKeepReason>;
    }> = [];
    for (const cleanup of pending) {
      const cancelled = cleanup.ended === "cancelled";
      const deleting = cancelled && policy.onCancel === "delete";
      const past = cancelled && !deleting ? yield* pastOf(cleanup) : undefined;
      for (const target of tips) {
        if (target.name !== cleanup.branch) continue;
        const local = target.scope === "local";
        const wanted =
          deleting || (local ? policy.deleteLocalAfterMerge : policy.deleteRemoteAfterMerge);
        if (!wanted) continue;
        // One with no commit of its own counts as merged from the start, yet the setting keeps it.
        if (past !== undefined && !past.delivered && target.sha === past.baseline) continue;
        // Commits on no remote keep a branch whatever this lifts, and once the local one went only
        // the owner's own setting or yes deletes the remote's.
        const unmerged = deleting || (past?.delivered === true && local);
        asked.push({
          target,
          confirmed: unmerged ? [...OWN_BRANCH, "unmerged"] : OWN_BRANCH,
        });
      }
    }
    const mergedHeads = new Set(
      pending.flatMap(({ mergedHead }) => (mergedHead === null ? [] : [mergedHead])),
    );
    const { outcomes } =
      asked.length === 0
        ? { outcomes: [] }
        : yield* hygiene.remove({ projectId, targets: asked }, { mergedHeads });

    let changed = false;
    for (const cleanup of pending) {
      const of = (scope: BranchTarget["scope"]) => {
        const tip = tips.find((one) => one.name === cleanup.branch && one.scope === scope);
        const outcome = outcomes.find(
          ({ target }) =>
            target.kind === "branch" && target.name === cleanup.branch && target.scope === scope,
        );
        return { tip, outcome, state: stateOf(tip, outcome, cleanup[scope]) };
      };
      const [local, remote] = [of("local"), of("remote")];
      const held = [local, remote].find(({ state }) => state === "kept");
      const gone = [local, remote].find(({ state, tip }) => state === "deleted" && tip);
      const next: StoredBranchCleanup = {
        ...cleanup,
        local: local.state,
        remote: remote.state,
        sha: gone?.tip?.sha ?? cleanup.sha,
        reason:
          held === undefined
            ? null
            : held.outcome === undefined
              ? "setting"
              : (held.outcome.reason ?? "failed"),
      };
      if (
        next.local === cleanup.local &&
        next.remote === cleanup.remote &&
        next.reason === cleanup.reason
      ) {
        continue;
      }
      changed = true;
      yield* branches.put(next);
      yield* Effect.logInfo("factory looked at an ended delivery's branch", {
        deliveryId: next.deliveryId,
        ...(repository === undefined ? {} : { repository }),
        branch: next.branch,
        local: next.local,
        remote: next.remote,
        reason: next.reason,
      });
    }
    return changed;
  });

  return FactoryBranchCleanup.of({
    ended: Effect.fn("FactoryBranchCleanup.ended")(
      function* (delivery, mergedHeads) {
        if (delivery.parentId !== null) return;
        yield* note(delivery, mergedHeads);
        // The base as it is now holds what just merged. Without it, branches only stay longer.
        if (delivery.state.status === "done") {
          yield* hygiene.fetch({ projectId: delivery.projectId }).pipe(Effect.ignore);
        }
        yield* sweep(delivery.projectId);
      },
      (effect, delivery) =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("factory could not clean up an ended delivery's branch", cause),
          ),
          Effect.annotateLogs({ deliveryId: delivery.deliveryId }),
        ),
    ),
  });
});

const stateOf = (
  tip: BranchTarget | undefined,
  outcome: CleanupOutcome | undefined,
  before: BranchState,
): BranchState =>
  tip === undefined
    ? before === "deleted"
      ? "deleted"
      : "absent"
    : outcome?.outcome === "removed"
      ? "deleted"
      : "kept";

export const layer = Layer.effect(FactoryBranchCleanup, make);
