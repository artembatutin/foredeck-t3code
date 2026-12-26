import { IsoDateTime, NonNegativeInt, PositiveInt } from "@t3tools/contracts/baseSchemas";
import { FactoryDeliveryId, FactoryTaskId } from "@t3tools/contracts/fd/factory";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { taskOfChild } from "./FactoryChildren.ts";
import type { FactoryBranchReadError, FactoryWorktreeMissingError } from "./git/branchFacts.ts";
import {
  type FactoryDeliveryWorkspaceState,
  makeDeliveryCheckouts,
  readDeliveryWorkspace,
} from "./git/deliveryWorkspace.ts";
import type { FactoryStoreError } from "./persistence/errors.ts";
import type { StoredFactoryDelivery } from "./persistence/FactoryDeliveryStore.ts";
import * as FactoryStageRunStore from "./persistence/FactoryStageRunStore.ts";
import * as FactoryTaskStore from "./persistence/FactoryTaskStore.ts";
import { acceptedReview, receiptFailed } from "./pipeline/state.ts";
import type { FactoryRecordDifference, FactoryRecordOutcome } from "./pipeline/state.ts";
import * as FactoryEvidence from "./verify/FactoryEvidence.ts";

/**
 * The delivery records no commit to approve: no worktree, no passing last receipt with its
 * evidence, or no passing review accepted in the current round.
 */
export class FactoryRecordBasisMissingError extends Schema.TaggedError<FactoryRecordBasisMissingError>()(
  "FactoryRecordBasisMissingError",
  { deliveryId: FactoryDeliveryId },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} records no verified, reviewed commit to approve.`;
  }
}

/**
 * Record approves the one task of a delivery, or a child's task in its parent; this delivery has
 * none, or several.
 */
export class FactoryRecordTaskError extends Schema.TaggedError<FactoryRecordTaskError>()(
  "FactoryRecordTaskError",
  { deliveryId: FactoryDeliveryId, tasks: NonNegativeInt },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} has ${this.tasks} tasks; record approves a delivery with one.`;
  }
}

export type FactoryRecordError =
  | FactoryRecordBasisMissingError
  | FactoryRecordTaskError
  | FactoryWorktreeMissingError
  | FactoryBranchReadError
  | FactoryEvidence.FactoryEvidenceError
  | FactoryStoreError;

/**
 * `approval-<taskId>.json`: the commit the task was approved for and the evidence behind it. A
 * parent's `approval.json` names no task: it approves the whole branch, by its integrate verify
 * and review.
 */
const FactoryApprovalEvidence = Schema.Struct({
  version: PositiveInt,
  deliveryId: FactoryDeliveryId,
  taskId: Schema.optionalKey(FactoryTaskId),
  headSha: Schema.String,
  tree: Schema.String,
  /** The passing receipt's `verify-<n>.json`. */
  receiptPath: Schema.String,
  /** The accepted review's `review-<n>.json`. */
  reviewPath: Schema.String,
  approvedAt: IsoDateTime,
});
const APPROVAL_EVIDENCE_VERSION = 1;
const ApprovalJson = Schema.fromJsonString(FactoryApprovalEvidence);
const encodeEvidence = Schema.encodeEffect(ApprovalJson);
const decodeEvidence = Schema.decodeEffect(ApprovalJson);

/**
 * The parent's `approval.json`, which its record wrote for the commit its whole branch was
 * approved for; none before any was written. One that cannot be read or decoded fails rather than
 * count as none.
 */
export const readBranchApproval = Effect.fn("FactoryRecord.readBranchApproval")(function* (
  deliveryId: FactoryDeliveryId,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const evidence = yield* FactoryEvidence.FactoryEvidence;
  const file = yield* evidence.approvalFile(deliveryId, null);
  const failed = (cause: unknown) =>
    new FactoryEvidence.FactoryEvidenceError({ operation: "read", path: file, cause });
  if (!(yield* fileSystem.exists(file).pipe(Effect.mapError(failed)))) return Option.none();
  return Option.some(
    yield* fileSystem
      .readFileString(file)
      .pipe(Effect.flatMap(decodeEvidence), Effect.mapError(failed)),
  );
});

/**
 * Approves only when HEAD and tree are the last receipt's, HEAD is the reviewed commit (or a refresh
 * merge of the base into the last approved one), and the tree is clean; a workspace reads as one, a
 * difference naming each repository that moved. Writes `approval-<taskId>.json` (a parent's
 * `approval.json`); any difference writes nothing and blocks.
 */
export class FactoryRecord extends Context.Service<
  FactoryRecord,
  {
    readonly record: (
      delivery: StoredFactoryDelivery,
    ) => Effect.Effect<FactoryRecordOutcome, FactoryRecordError>;
  }
>()("t3/fd/factory/FactoryRecord") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const evidence = yield* FactoryEvidence.FactoryEvidence;
  const tasks = yield* FactoryTaskStore.FactoryTaskStore;
  const stageRuns = yield* FactoryStageRunStore.FactoryStageRunStore;
  const gitContext = yield* Effect.context<FileSystem.FileSystem | GitVcsDriver.GitVcsDriver>();
  const checkoutsOf = yield* makeDeliveryCheckouts;
  const evidenceContext = yield* Effect.context<
    FileSystem.FileSystem | FactoryEvidence.FactoryEvidence
  >();

  /** What the approval covers: the verified commit, its receipt's and review's evidence. */
  const basisOf = Effect.fn("FactoryRecord.basis")(function* (delivery: StoredFactoryDelivery) {
    const { deliveryId, state } = delivery;
    const receipt = state.receipts.at(-1);
    const review = acceptedReview(state);
    // The receipt's JSON is on the verify or refresh attempt that recorded it, the last one.
    const verify = (yield* stageRuns.listByDelivery(deliveryId)).findLast(
      (run) => run.stage === "verify" || run.stage === "refresh",
    );
    if (
      state.worktreePath === null ||
      receipt === undefined ||
      receiptFailed(receipt) ||
      review === undefined ||
      review.summary.blocking ||
      verify?.outcome !== "passed" ||
      verify.evidencePath === null
    ) {
      return yield* new FactoryRecordBasisMissingError({ deliveryId });
    }
    return {
      worktreePath: state.worktreePath,
      receipt,
      receiptPath: verify.evidencePath,
      review,
    };
  });

  /** The task the delivery's record approves: its one task, or a child's in its parent. */
  const taskOf = Effect.fn("FactoryRecord.task")(function* (delivery: StoredFactoryDelivery) {
    const { deliveryId, parentId } = delivery;
    if (parentId !== null) {
      const task = taskOfChild(parentId, yield* tasks.listByDelivery(parentId), deliveryId);
      return task ?? (yield* new FactoryRecordTaskError({ deliveryId, tasks: 0 }));
    }
    const stored = yield* tasks.listByDelivery(deliveryId);
    const [task] = stored;
    if (task === undefined || stored.length > 1) {
      return yield* new FactoryRecordTaskError({ deliveryId, tasks: stored.length });
    }
    return task;
  });

  /**
   * Whether HEAD is the refresh round's merge commit: its first parent the commit last approved
   * (the reviewed one, or an earlier refresh's merge of it), its second the base tip it merged.
   * In a workspace, each moved base's repository holds such a merge, every other one its approved
   * commit; in a round of pins, each repository moved only by commits that pin its submodules.
   */
  const isRefreshOf = Effect.fn("FactoryRecord.isRefreshOf")(function* (
    delivery: StoredFactoryDelivery,
    worktreePath: string,
    approvedSha: string | null,
    repositories: FactoryDeliveryWorkspaceState["repositories"],
  ) {
    const { refresh, receipts } = delivery.state;
    if (refresh === undefined || approvedSha === null) return false;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const mergesOnto = (cwd: string, approved: string, base: string) =>
      git
        .execute({
          operation: "FactoryRecord.refreshParents",
          cwd,
          args: ["rev-list", "--parents", "-n", "1", "HEAD"],
          allowNonZeroExit: true,
          timeoutMs: 30_000,
        })
        .pipe(
          Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout.trim().split(" ") : [])),
          Effect.catchTags({ GitCommandError: () => Effect.succeed([]) }),
          Effect.map(
            (parents) => parents.length === 3 && parents[1] === approved && parents[2] === base,
          ),
        );
    if ("base" in refresh) return yield* mergesOnto(worktreePath, approvedSha, refresh.base);
    const approved = receipts.findLast(({ headSha }) => headSha === approvedSha)?.repositories;
    if (approved === undefined || repositories === undefined) return false;
    const headOf = (name: string) => repositories.find((each) => each.name === name)?.headSha;
    /** Whether every commit from `approved` to HEAD only moves a pin to the checkout's head. */
    const pinsOnto = Effect.fnUntraced(function* (name: string, cwd: string, approved: string) {
      const run = (args: ReadonlyArray<string>) =>
        git
          .execute({
            operation: "FactoryRecord.pins",
            cwd,
            args,
            allowNonZeroExit: true,
            timeoutMs: 30_000,
            maxOutputBytes: 1_000_000,
          })
          .pipe(Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }));
      const commits = yield* run(["rev-list", "--parents", `${approved}..HEAD`]);
      const onto = yield* run(["merge-base", "--is-ancestor", approved, "HEAD"]);
      const diff = yield* run([
        "diff",
        "--raw",
        "-z",
        "--no-renames",
        "--no-abbrev",
        approved,
        "HEAD",
      ]);
      if (commits?.exitCode !== 0 || onto?.exitCode !== 0 || diff?.exitCode !== 0) return false;
      if (commits.stdout.split("\n").some((line) => line.trim().split(" ").length > 2))
        return false;
      // `:<old mode> <new mode> <old id> <new id> <status>\0<path>\0`, one pair per changed path.
      const fields = diff.stdout.split("\0");
      for (let index = 0; index + 1 < fields.length; index += 2) {
        const [, newMode, , newId] = fields[index]!.split(" ");
        const submodule = fields[index + 1]!;
        const checkout = name === "" ? submodule : `${name}/${submodule}`;
        if (newMode !== "160000" || newId === undefined || headOf(checkout) !== newId) return false;
      }
      return true;
    });
    for (const { name, path, headSha } of repositories) {
      const approvedHead = approved.find((verified) => verified.path === name)?.headSha;
      if (approvedHead === undefined) return false;
      if ("pins" in refresh) {
        if (headSha === approvedHead) continue;
        const pinned = refresh.pins.some((pin) => pin.submodule === name && pin.commit === headSha);
        if (!pinned && !(yield* pinsOnto(name, path, approvedHead))) return false;
        continue;
      }
      const moved = refresh.repositories.find((each) => each.name === name);
      if (
        moved === undefined
          ? headSha !== approvedHead
          : !(yield* mergesOnto(path, approvedHead, moved.base))
      ) {
        return false;
      }
    }
    return true;
  });

  const record: FactoryRecord["Service"]["record"] = Effect.fn("FactoryRecord.record")(
    function* (delivery) {
      const { deliveryId } = delivery;
      const basis = yield* basisOf(delivery);
      // A parent's tasks are its children's; it approves its branch, not one of them.
      const task = delivery.state.kind === "parent" ? null : yield* taskOf(delivery);

      const checkouts = yield* checkoutsOf(delivery.state);
      const current = yield* readDeliveryWorkspace(basis.worktreePath, checkouts).pipe(
        Effect.provideContext(gitContext),
      );
      const { receipt } = basis;
      const differences: Array<FactoryRecordDifference> = [];
      if (current.headSha !== receipt.headSha) differences.push("head_changed");
      if (current.tree !== receipt.tree) differences.push("tree_changed");
      if (current.headSha !== basis.review.summary.headSha) {
        const approvedSha =
          task === null
            ? Option.getOrUndefined(
                yield* readBranchApproval(deliveryId).pipe(Effect.provideContext(evidenceContext)),
              )?.headSha
            : task.lastReviewedSha;
        const refreshed = yield* isRefreshOf(
          delivery,
          basis.worktreePath,
          approvedSha ?? null,
          current.repositories,
        ).pipe(Effect.provideContext(gitContext));
        if (!refreshed) differences.push("not_reviewed");
      }
      if (!current.clean) differences.push("tree_dirty");
      if (differences.length > 0) {
        const moved = current.repositories
          ?.filter(
            ({ name, headSha, clean }) =>
              !clean ||
              receipt.repositories?.find((verified) => verified.path === name)?.headSha !== headSha,
          )
          .map(({ name }) => name);
        return {
          type: "mismatch",
          expected: { headSha: receipt.headSha, tree: receipt.tree },
          actual: { headSha: current.headSha, tree: current.tree, clean: current.clean },
          differences,
          ...(moved === undefined ? {} : { repositories: moved }),
        } satisfies FactoryRecordOutcome;
      }

      const file = yield* evidence.approvalFile(deliveryId, task?.taskId ?? null);
      yield* encodeEvidence({
        version: APPROVAL_EVIDENCE_VERSION,
        deliveryId,
        ...(task === null ? {} : { taskId: task.taskId }),
        headSha: current.headSha,
        tree: current.tree,
        receiptPath: basis.receiptPath,
        reviewPath: basis.review.evidencePath,
        approvedAt: DateTime.formatIso(yield* DateTime.now),
      }).pipe(
        Effect.flatMap((json) => fileSystem.writeFileString(file, json)),
        Effect.mapError(
          (cause) =>
            new FactoryEvidence.FactoryEvidenceError({ operation: "write", path: file, cause }),
        ),
      );
      if (task === null) {
        return { type: "approved", evidencePath: file } satisfies FactoryRecordOutcome;
      }
      const updated = yield* tasks.setLastReviewedSha({
        deliveryId: task.deliveryId,
        taskId: task.taskId,
        sha: current.headSha,
      });
      if (Option.isNone(updated)) {
        return yield* new FactoryRecordTaskError({ deliveryId, tasks: 0 });
      }
      return { type: "approved", evidencePath: file } satisfies FactoryRecordOutcome;
    },
  );

  return FactoryRecord.of({ record });
});

export const layer = Layer.effect(FactoryRecord, make);
