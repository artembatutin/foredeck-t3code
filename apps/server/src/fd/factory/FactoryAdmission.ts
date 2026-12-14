import { FactoryDeliveryId, FactoryRole } from "@t3tools/contracts/fd/factory";
import type { WorkStatus } from "@t3tools/contracts/fd/work-management";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  type AutomaticTurn,
  type AutomaticTurnDecisionError,
  type AutomaticTurnOutcome,
  type BackgroundWakeTurn,
  ran,
} from "../../orchestration-v2/AutomaticTurnGate.ts";
import type { FactoryEffect } from "./pipeline/state.ts";

/**
 * Whether something outside Factory manages a root delivery (a single item, or a parent with its
 * children): `never` for a delivery nothing manages, `active` while its manager admits its work,
 * `retired` once that management has ended or is ending, after which nothing of the root runs
 * again on its manager's behalf.
 */
export type FactoryManagement = "never" | "active" | "retired";

/** Why a managed root refuses an effect; the delivery blocks with the category's fixed text. */
export const FactoryAdmissionRefusal = Schema.Literals([
  "revoked",
  "scope_changed",
  "unreadable",
  "item_closed",
  "ended",
]);
export type FactoryAdmissionRefusal = typeof FactoryAdmissionRefusal.Type;

/**
 * What the port decides for an effect: run it now, leave it waiting until a redispatch runs it
 * (see `FactoryService.redispatch`), or refuse it, which blocks the delivery.
 */
export type FactoryAdmissionDecision =
  | { readonly type: "proceed" }
  | { readonly type: "defer" }
  | { readonly type: "refuse"; readonly category: FactoryAdmissionRefusal };

/** An effect a delivery is about to run; close-outs are never asked about. */
export interface FactoryAdmissionEntry {
  /** The root delivery: a child's parent, any other delivery itself. */
  readonly root: FactoryDeliveryId;
  readonly deliveryId: FactoryDeliveryId;
  readonly effectId: number;
  readonly effectType: Exclude<FactoryEffect["type"], "close_out">;
  /** Whether admitting it needs a fresh read of the root's Work item; see `isFreshEffect`. */
  readonly fresh: boolean;
}

/**
 * A launch of a managed root's family about to send its opening message, the one message that
 * renders the delivery's Work item: the scope fingerprint (`workItemScopeFingerprint`) and status
 * of the very read that message renders. A child's launch also says whether its item still says
 * what Factory wrote for its task, rendered from the parent's frozen task row.
 */
export interface FactoryOpening {
  /** The root delivery: a child's parent, any other delivery itself. */
  readonly root: FactoryDeliveryId;
  readonly deliveryId: FactoryDeliveryId;
  readonly role: FactoryRole;
  readonly fingerprint: string;
  readonly status: WorkStatus;
  /** Present exactly for a child's launch. */
  readonly childScopeMatches?: boolean;
}

/** Whether the opening may be sent; a refusal blocks the delivery with the category's text. */
export type FactoryOpeningDecision =
  | { readonly type: "allow" }
  | { readonly type: "refuse"; readonly category: FactoryAdmissionRefusal };

/**
 * The port could not read what the root's manager holds. Never taken as `never`: a caller that
 * cannot tell whether a root is managed does nothing on its behalf.
 */
export class FactoryAdmissionReadError extends Schema.TaggedError<FactoryAdmissionReadError>()(
  "FactoryAdmissionReadError",
  { root: FactoryDeliveryId, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Factory could not read whether delivery ${this.root} is managed.`;
  }
}

/**
 * Whether admitting the effect needs a fresh read of the root's Work item: each launch, turn,
 * child creation and PR stage starts agent work from, or publishes, what the item says. Every
 * other effect reads or judges what the delivery already holds. Close-outs are never admitted.
 */
const FRESH: Readonly<Record<FactoryEffect["type"], boolean>> = {
  launch_thread: true,
  send_fix_commit_turn: true,
  send_plan_retry_turn: true,
  send_replan_turn: true,
  send_review_retry_turn: true,
  send_repair_turn: true,
  send_review_follow_up_turn: true,
  send_conflict_turn: true,
  send_owner_answer_turn: true,
  create_children: true,
  open_pr: true,
  merge_pr: false,
  refresh_base: false,
  check_settle: false,
  run_command: false,
  read_fallback_plan: false,
  read_fallback_review: false,
  record_approval: false,
  start_child: false,
  close_out: false,
};

export const isFreshEffect = (type: FactoryEffect["type"]) => FRESH[type];

/** The fixed text a refused effect's block shows after what Factory did not do. */
export const admissionRefusalText: Readonly<Record<FactoryAdmissionRefusal, string>> = {
  revoked:
    "The project assistant no longer authorizes this delivery. Authorize it again in the assistant and Resume, or cancel the delivery.",
  scope_changed:
    "The Work item changed after the project assistant authorized it. Restore the authorized content and Resume, or cancel the delivery.",
  unreadable:
    "The Work item could not be read to confirm what the project assistant authorized. Check its Work source, then Resume.",
  item_closed: "The Work item is done or cancelled. Reopen it and Resume, or cancel the delivery.",
  ended:
    "The project assistant assignment for this delivery has ended. Retry the assignment for a new delivery.",
};

/**
 * The root's manager refused the launch's opening (see `FactoryAdmission.authorizeOpening`), so
 * the launch sent none; its message is the refusal's fixed text.
 */
export class FactoryOpeningRefusedError extends Schema.TaggedError<FactoryOpeningRefusedError>()(
  "FactoryOpeningRefusedError",
  { deliveryId: FactoryDeliveryId, role: FactoryRole, category: FactoryAdmissionRefusal },
) {
  override get message(): string {
    return admissionRefusalText[this.category];
  }
}

export const isFactoryOpeningRefusedError = Schema.is(FactoryOpeningRefusedError);

/**
 * A turn core would start on its own on a managed root's family thread that Factory could not show
 * to be its owner's: `factory` carries on Factory's work, `unknown` shows no owner, `retired` means
 * management ended or is ending. `admit` runs `dispatch` inline or not at all; a native wake's
 * `hand` may also keep it for later, or `drop` it where the offer can be cleared.
 */
export type FactoryAutomaticTurn<A, E, R> = {
  readonly root: FactoryDeliveryId;
  readonly provenance: "factory" | "unknown";
  readonly management: Exclude<FactoryManagement, "never">;
} & (
  | {
      readonly via: "admit";
      readonly turn: Exclude<AutomaticTurn, BackgroundWakeTurn>;
      readonly dispatch: Effect.Effect<A, E, R>;
    }
  | {
      readonly via: "hand";
      readonly turn: BackgroundWakeTurn;
      readonly dispatch: Effect.Effect<A, E>;
      readonly drop?: Effect.Effect<void>;
      /**
       * Whether a kept `dispatch` may still run, asked right before it is admitted; refused, it
       * stays kept, blocked until its root is restored. Absent, nothing holds it back.
       */
      readonly allowed?: Effect.Effect<boolean>;
    }
);

const proceed: FactoryAdmissionDecision = { type: "proceed" };
const allow: FactoryOpeningDecision = { type: "allow" };

/**
 * How Factory asks a root's manager before acting for it, without importing the manager. Every
 * effect but a close-out runs only on `enter`'s `proceed`; `defer` stores it as waiting until a
 * redispatch, and a refusal blocks. A non-`never` launch asks `authorizeOpening` again right before
 * its opening message. The default manages nothing, so Factory runs as it does without a manager.
 */
export class FactoryAdmission extends Context.Reference<{
  readonly management: (
    root: FactoryDeliveryId,
  ) => Effect.Effect<FactoryManagement, FactoryAdmissionReadError>;
  /**
   * False only when no root is or ever was managed, so no family can be a managed one; a failed
   * read answers true. Left out, a root may be managed.
   */
  readonly managesAny?: Effect.Effect<boolean>;
  readonly enter: (
    entry: FactoryAdmissionEntry,
  ) => Effect.Effect<FactoryAdmissionDecision, FactoryAdmissionReadError>;
  readonly deferredDemand: (effect: {
    readonly root: FactoryDeliveryId;
    readonly deliveryId: FactoryDeliveryId;
    readonly effectId: number;
  }) => Effect.Effect<boolean, FactoryAdmissionReadError>;
  readonly authorizeOpening: (
    opening: FactoryOpening,
  ) => Effect.Effect<FactoryOpeningDecision, FactoryAdmissionReadError>;
  readonly automaticTurn: <A, E, R>(
    turn: FactoryAutomaticTurn<A, E, R>,
  ) => Effect.Effect<AutomaticTurnOutcome<A>, E | AutomaticTurnDecisionError, R>;
  /**
   * The manager's queue rank for each root it manages or ever managed, null for one it has not
   * ranked. Any other root is left out. For a listing to show; nothing is decided by it.
   */
  readonly queuePriorities: (
    roots: ReadonlyArray<FactoryDeliveryId>,
  ) => Effect.Effect<ReadonlyMap<FactoryDeliveryId, number | null>, FactoryAdmissionReadError>;
  /** A counter that rises when a queue rank may have changed: its value now, then each move. */
  readonly queueChanges: Stream.Stream<number>;
}>("t3/fd/factory/FactoryAdmission", {
  defaultValue: () => ({
    queuePriorities: () => Effect.succeed(new Map()),
    queueChanges: Stream.concat(Stream.succeed(0), Stream.never),
    management: () => Effect.succeed("never"),
    managesAny: Effect.succeed(false),
    enter: () => Effect.succeed(proceed),
    deferredDemand: () => Effect.succeed(false),
    authorizeOpening: () => Effect.succeed(allow),
    automaticTurn: (turn) => Effect.map(turn.dispatch, ran),
  }),
}) {}
