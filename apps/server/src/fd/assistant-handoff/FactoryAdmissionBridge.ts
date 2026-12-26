import {
  MessageId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as Effect from "effect/Effect";

import {
  type AutomaticTurn,
  AutomaticTurnDecisionError,
  notNow,
  ran,
} from "../../orchestration-v2/AutomaticTurnGate.ts";
import * as DelegatedTaskQuestionReactor from "../../orchestration-v2/DelegatedTaskQuestionReactor.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { currentDelegatedCompletionDelivery } from "../../orchestration-v2/ProviderContinuationService.ts";
import { HandoffAdmission, HandoffBackend } from "../assistant/index.ts";
import { FactoryAdmission } from "../factory/index.ts";

type Port = typeof FactoryAdmission.FactoryAdmission.Service;

/** The fresh read of a root's item a decision asked for; a failed or invalid read is a result. */
export const readWorkWith =
  (backend: typeof HandoffBackend.HandoffBackend.Service) => (item: HandoffAdmission.ItemRef) =>
    backend.read(item).pipe(
      Effect.map((read): HandoffAdmission.WorkRead =>
        read.invalid
          ? { type: "unreadable" }
          : { type: "read", fingerprint: read.fingerprint, status: read.status },
      ),
      Effect.catchTags({
        HandoffBackendError: () =>
          Effect.succeed<HandoffAdmission.WorkRead>({ type: "unreadable" }),
      }),
    );

/**
 * Factory's admission port over `HandoffAdmission`; roots the assistant never claimed are unmanaged.
 * A decision needing a fresh Work read stops short; the read runs here, outside any SQL transaction,
 * and the decision is retried with it. Admitted turns run inline under their admission; a waiting
 * native wake is kept for its grant. Undecidable cases fail as producers expect, deciding nothing.
 */
export const make = Effect.gen(function* () {
  const admission = yield* HandoffAdmission.HandoffAdmission;
  const backend = yield* HandoffBackend.HandoffBackend;

  const readWork = readWorkWith(backend);

  /** Runs `decide` once, and again with a fresh read when it asked for one. */
  const withWork = Effect.fn("FactoryAdmissionBridge.withWork")(function* <
    X extends { readonly decision: { readonly type: string } },
    E,
    R,
  >(decide: (work: HandoffAdmission.WorkRead | undefined) => Effect.Effect<X, E, R>) {
    const first = yield* decide(undefined);
    if (!HandoffAdmission.needsWork(first.decision)) return first;
    return yield* decide(yield* readWork(first.decision.item));
  });

  const readFailed = (root: string) => (cause: HandoffAdmission.HandoffAdmissionError) =>
    new FactoryAdmission.FactoryAdmissionReadError({ root: root as never, cause });

  /** Never-managed roots never become managed: a root is claimed before its delivery exists. */
  const managed = (root: string) =>
    Effect.map(admission.management(root), (management) => management !== "never");

  const management: Port["management"] = (root) =>
    admission.management(root).pipe(
      // Factory routes an ending root as a retired one; the assistant decides from its own row.
      Effect.map((state) => (state === "ending" ? "retired" : state)),
      Effect.mapError(readFailed(root)),
    );

  const enter: Port["enter"] = Effect.fn("FactoryAdmissionBridge.enter")(
    function* (entry: Parameters<Port["enter"]>[0]) {
      if (!(yield* managed(entry.root))) return { type: "proceed" } as const;
      // The effect's job is counted in Factory's activity before it asks, so its admission is
      // dispatched once the decision returns.
      const { decision } = yield* withWork((work) =>
        admission.dispatchAdmitted(
          admission.enter(
            {
              root: entry.root,
              deliveryId: entry.deliveryId,
              effectId: entry.effectId,
              fresh: entry.fresh,
            },
            work,
          ),
          () => Effect.void,
        ),
      );
      switch (decision.type) {
        case "proceed":
          return { type: "proceed" } as const;
        case "defer":
          return { type: "defer" } as const;
        case "refuse":
          return { type: "refuse", category: decision.category } as const;
        case "needs_work":
          return { type: "refuse", category: "unreadable" } as const;
      }
    },
    (effect, entry) => effect.pipe(Effect.mapError(readFailed(entry.root))),
  );

  const authorizeOpening: Port["authorizeOpening"] = Effect.fn(
    "FactoryAdmissionBridge.authorizeOpening",
  )(
    function* (opening: Parameters<Port["authorizeOpening"]>[0]) {
      if (!(yield* managed(opening.root))) return { type: "allow" } as const;
      const { decision } = yield* withWork((work) =>
        Effect.map(
          admission.authorizeOpening({
            root: opening.root,
            fingerprint: opening.fingerprint,
            status: opening.status,
            ...(opening.childScopeMatches === undefined
              ? {}
              : { childScopeMatches: opening.childScopeMatches }),
            ...(work === undefined ? {} : { work }),
          }),
          (decided) => ({ decision: decided }),
        ),
      );
      return decision.type === "allow"
        ? ({ type: "allow" } as const)
        : ({
            type: "refuse",
            category: decision.type === "refuse" ? decision.category : "unreadable",
          } as const);
    },
    (effect, opening) => effect.pipe(Effect.mapError(readFailed(opening.root))),
  );

  const deferredDemand: Port["deferredDemand"] = (effect) =>
    admission.deferredDemand(effect).pipe(Effect.mapError(readFailed(effect.root)));

  const automaticTurn: Port["automaticTurn"] = (turn) => {
    const undecided = (cause: HandoffAdmission.HandoffAdmissionError) =>
      new AutomaticTurnDecisionError({
        kind: turn.turn.kind,
        thread: turn.turn.threadId,
        stage: "admission",
        cause,
      });
    const presented: AutomaticTurn = turn.turn;
    // A native wake that waits is kept, its failures logged, since nothing waits for it.
    const kept =
      turn.via === "hand"
        ? {
            dispatch: turn.dispatch.pipe(
              Effect.asVoid,
              Effect.catchCause((cause) =>
                Effect.logWarning("a kept native wake's dispatch failed", cause),
              ),
            ),
            ...(turn.drop === undefined ? {} : { drop: turn.drop }),
            ...(turn.allowed === undefined ? {} : { allowed: turn.allowed }),
          }
        : undefined;
    return Effect.gen(function* () {
      const { decision, value } = yield* withWork((work) =>
        admission.dispatchAdmitted(
          admission
            .decideTurn({
              root: turn.root,
              provenance: turn.provenance,
              turn: presented,
              ...(work === undefined ? {} : { work }),
              ...(kept === undefined ? {} : { kept }),
            })
            .pipe(Effect.mapError(undecided)),
          () => turn.dispatch,
        ),
      );
      switch (decision.type) {
        case "admitted":
          if (value._tag === "Some") return ran(value.value);
          return yield* undecided(
            new HandoffAdmission.HandoffAdmissionError({
              operation: "dispatched",
              root: turn.root,
              cause: "The admitted turn returned nothing.",
            }),
          );
        case "unmanaged":
          return ran(yield* turn.dispatch);
        case "demand":
        case "blocked":
        case "needs_work":
        // Its dispatch already in flight runs it; this presentation runs nothing more.
        case "in_flight":
          return notNow("deferred");
        case "declined":
          // Only an offer that can be cleared is.
          if (decision.clear && turn.via === "hand" && turn.drop !== undefined) yield* turn.drop;
          return notNow("declined");
      }
    });
  };

  return FactoryAdmission.FactoryAdmission.of({
    management,
    // A failed read may hide a managed root, so it answers as if one were managed.
    managesAny: admission.managesAny.pipe(Effect.orElseSucceed(() => true)),
    enter,
    deferredDemand,
    authorizeOpening,
    automaticTurn,
    queueChanges: admission.queueChanges,
    queuePriorities: Effect.fn("FactoryAdmission.queuePriorities")((roots) =>
      admission.queuePriorities(roots).pipe(
        Effect.map(
          (priorities) =>
            new Map(
              roots.flatMap((root) => {
                const priority = priorities.get(root);
                return priority === undefined ? [] : [[root, priority] as const];
              }),
            ),
        ),
        Effect.mapError(readFailed(roots[0] ?? "")),
      ),
    ),
  });
});

/**
 * The assistant's redelivery of reserved automatic turns (see `HandoffRedelivery`): a question
 * through the question reactor, a completion on the continuation worker's shared queue, a native
 * wake through the dispatch the assistant's admission kept.
 */
export const makeRedelivery = Effect.gen(function* () {
  const admission = yield* HandoffAdmission.HandoffAdmission;
  const readWork = readWorkWith(yield* HandoffBackend.HandoffBackend);
  const questions = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
  const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  const redeliver: (typeof HandoffBackend.HandoffRedelivery.Service)["redeliver"] = (demand) => {
    const failedAs =
      (kind: HandoffBackend.HandoffRedeliveryError["kind"]) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.mapError((cause) => new HandoffBackend.HandoffRedeliveryError({ kind, cause })),
        );
    switch (demand.kind) {
      case "delegated_question":
        if (demand.childThreadId === null || demand.requestId === null) {
          return admission.moot(demand.id).pipe(Effect.as("moot" as const), failedAs(demand.kind));
        }
        return questions
          .redeliver({
            childThreadId: ThreadId.make(demand.childThreadId),
            requestId: RuntimeRequestId.make(demand.requestId),
          })
          .pipe(
            Effect.filterOrElse(
              (outcome) => outcome !== "moot",
              () => Effect.as(admission.moot(demand.id), "moot" as const),
            ),
            failedAs(demand.kind),
          );
      case "delegated_completion":
        if (
          demand.threadId === null ||
          demand.providerThreadId === null ||
          demand.driver === null ||
          demand.parentRunId === null ||
          demand.generation === null ||
          demand.messageId === null
        ) {
          return admission.moot(demand.id).pipe(Effect.as("moot" as const), failedAs(demand.kind));
        }
        // The worker reads the cohort again before it dispatches, under the thread's lock.
        const offer = requests
          .offer({
            threadId: ThreadId.make(demand.threadId),
            providerThreadId: ProviderThreadId.make(demand.providerThreadId),
            driver: ProviderDriverKind.make(demand.driver),
            detail: null,
            delegatedCompletion: {
              parentRunId: RunId.make(demand.parentRunId),
              generation: demand.generation,
              messageId: MessageId.make(demand.messageId),
            },
            delivery: "message_text",
          })
          .pipe(Effect.as("offered" as const));
        // A completion read since leaves the worker nothing to dispatch, and its reservation
        // would hold the slot until the lease expired.
        return Effect.flatMap(currency(demand), (current) =>
          current === "not_current"
            ? admission
                .moot(demand.id)
                .pipe(Effect.as("moot" as const), failedAs("delegated_completion"))
            : offer,
        );
      case "background_wake":
        // Admitted only once the root's authority and a fresh read of its item confirm it.
        return Effect.gen(function* () {
          const first = yield* admission.redeliverNative(demand.id);
          const outcome =
            first.type === "needs_work"
              ? yield* admission.redeliverNative(demand.id, yield* readWork(first.item))
              : first;
          switch (outcome.type) {
            case "dispatched":
            case "lost":
            case "blocked":
              return outcome.type;
            case "stale":
            case "needs_work":
              return "none" as const;
          }
        }).pipe(failedAs(demand.kind));
      case "pull_request_wake":
      case "usage_limit_resume":
      case "effect":
        return Effect.succeed("none" as const);
    }
  };

  /** Whether a reserved question or completion still needs delivering, as its source holds it. */
  const currency: (typeof HandoffBackend.HandoffRedelivery.Service)["currency"] = (demand) => {
    const { childThreadId, requestId, threadId, parentRunId, generation, messageId } = demand;
    const read =
      demand.kind === "delegated_question" && childThreadId !== null && requestId !== null
        ? projections
            .getRuntimeResponseContext(
              ThreadId.make(childThreadId),
              RuntimeRequestId.make(requestId),
            )
            .pipe(
              Effect.map(
                (context) =>
                  context.request?.status === "pending" && context.request.kind === "user_input",
              ),
              Effect.catchTags({
                ProjectionStoreThreadNotFoundError: () => Effect.succeed(false),
              }),
            )
        : demand.kind === "delegated_completion" &&
            threadId !== null &&
            parentRunId !== null &&
            generation !== null &&
            messageId !== null
          ? Effect.gen(function* () {
              const completion = {
                parentRunId: RunId.make(parentRunId),
                generation,
                messageId: MessageId.make(messageId),
              };
              const projection = yield* projections.getThreadRecords(
                ThreadId.make(threadId),
                ["messages", "runs", "providerTurns"],
                { messageIds: [completion.messageId] },
              );
              return currentDelegatedCompletionDelivery(projection, completion) !== undefined;
            }).pipe(
              Effect.catchTags({
                ProjectionStoreThreadNotFoundError: () => Effect.succeed(false),
              }),
            )
          : Effect.succeed(true);
    return read.pipe(
      Effect.map((current) => (current ? ("current" as const) : ("not_current" as const))),
      Effect.orElseSucceed(() => "unreadable" as const),
    );
  };

  return HandoffBackend.HandoffRedelivery.of({ redeliver, currency });
});
