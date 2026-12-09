import {
  type PullRequestRef,
  type PullRequestReviewCommentDraft,
  ThreadId,
} from "@t3tools/contracts";
import {
  AGENT_REVIEW_CONCERNS_MAX,
  type AgentReviewCheck,
  type AgentReviewCloseInput,
  type AgentReviewConcern,
  AgentReviewConcernId,
  type AgentReviewConcernState,
  type AgentReviewEditInput,
  AgentReviewError,
  type AgentReviewFixInput,
  type AgentReviewGetInput,
  type AgentReviewGetResult,
  type AgentReviewPostInput,
  type AgentReviewProposal,
  AgentReviewProposalId,
  type AgentReviewSetDiscardedInput,
  type AgentReviewSeverity,
  type AgentReviewStartInput,
  type AgentReviewStartResult,
  type AgentReviewWriteResult,
} from "@t3tools/contracts/fd/agent-review";
import type { PullRequestDiffSide, PullRequestReviewVerdict } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { reviewPositionInPatch } from "../../pullRequest/pullRequestReviewPosition.ts";
import { lineAfterCommit, type TrackedLine } from "./lines.ts";
import { type StoredReview, ReviewStore } from "./persistence/ReviewStore.ts";
import {
  fixThreadTitle,
  pullRequestLabel,
  renderConcernComment,
  renderFixPrompt,
  renderReviewBody,
  renderReviewPrompt,
  reviewThreadTitle,
} from "./protocol.ts";
import { ReviewPorts } from "./ReviewPorts.ts";

/** A concern as the reviewing agent proposes it. */
export interface ProposedConcern {
  readonly severity: AgentReviewSeverity;
  readonly file: string;
  readonly line: number | null;
  readonly side: PullRequestDiffSide;
  readonly body: string;
  readonly suggestedFix?: string | undefined;
}

export interface ProposeReviewInput {
  readonly threadId: ThreadId;
  readonly headSha: string;
  readonly verdict: PullRequestReviewVerdict;
  readonly summary: string;
  readonly checks: ReadonlyArray<AgentReviewCheck>;
  readonly notVerified: ReadonlyArray<string>;
  readonly concerns: ReadonlyArray<ProposedConcern>;
}

/** How many diff pages a post reads to place its comments, as `pull_request_review` does. */
const DIFF_PAGES = 10;
/** How many times a write that lost a race to another writer is retried on the newer proposal. */
const WRITE_ATTEMPTS = 3;

const invalid = (message: string) => new AgentReviewError({ reason: "invalid_request", message });
const notFound = (message: string) => new AgentReviewError({ reason: "not_found", message });

/** A second proposal replaces only these; posted, fixing, fixed and discarded concerns stay. */
const isProposed = (concern: AgentReviewConcern) => concern.state.type === "proposed";

export interface PullRequestReviewServiceShape {
  /** Checks the pull request out and starts a review thread on it. */
  readonly start: (
    input: AgentReviewStartInput,
  ) => Effect.Effect<AgentReviewStartResult, AgentReviewError>;
  readonly get: (
    input: AgentReviewGetInput,
  ) => Effect.Effect<AgentReviewGetResult, AgentReviewError>;
  /** Stores the review thread's proposal; nothing reaches the host. */
  readonly propose: (
    input: ProposeReviewInput,
  ) => Effect.Effect<
    { readonly proposal: AgentReviewProposal; readonly kept: number },
    AgentReviewError
  >;
  readonly edit: (
    input: AgentReviewEditInput,
  ) => Effect.Effect<AgentReviewWriteResult, AgentReviewError>;
  readonly setDiscarded: (
    input: AgentReviewSetDiscardedInput,
  ) => Effect.Effect<AgentReviewWriteResult, AgentReviewError>;
  /** Posts the chosen concerns as one review on the host. */
  readonly post: (
    input: AgentReviewPostInput,
  ) => Effect.Effect<AgentReviewWriteResult, AgentReviewError>;
  /** Starts one thread in the review's worktree that fixes the chosen concerns. */
  readonly fix: (
    input: AgentReviewFixInput,
  ) => Effect.Effect<AgentReviewWriteResult, AgentReviewError>;
  /** Closes the proposal, settles the review thread and removes its worktree when free. */
  readonly close: (
    input: AgentReviewCloseInput,
  ) => Effect.Effect<AgentReviewProposal, AgentReviewError>;
  /** A run of `threadId` ended: a fix thread whose worktree moved marks its concerns fixed. */
  readonly runEnded: (threadId: ThreadId) => Effect.Effect<void, AgentReviewError>;
}

const unavailable = () =>
  Effect.fail(
    new AgentReviewError({
      reason: "unavailable",
      message: "Agent review is not available on this server.",
    }),
  );

/**
 * A reference, not a required service, as code quality's is: every transport and test harness
 * that registers the MCP tools runs without wiring it, on this default that refuses. The server
 * provides the live one.
 */
export class PullRequestReviewService extends Context.Reference<PullRequestReviewServiceShape>(
  "t3/fd/pull-request-review/PullRequestReviewService",
  {
    defaultValue: () => ({
      start: unavailable,
      get: () => Effect.succeed({ proposal: null }),
      propose: unavailable,
      edit: unavailable,
      setDiscarded: unavailable,
      post: unavailable,
      fix: unavailable,
      close: unavailable,
      runEnded: () => Effect.void,
    }),
  },
) {}

const make = Effect.gen(function* () {
  const store = yield* ReviewStore;
  const ports = yield* ReviewPorts;
  const crypto = yield* SecureRandom.SecureRandom;

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const refOf = (review: StoredReview): PullRequestRef => ({
    projectId: review.projectId,
    ...(review.host === null ? {} : { host: review.host }),
    repository: review.repository,
    number: review.number,
  });

  const requireReviewOfProposal = (proposalId: AgentReviewProposalId) =>
    store.getByProposal(proposalId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(notFound("No review proposal has this id.")),
          onSome: (review) =>
            review.proposal === null
              ? Effect.fail(notFound("No review proposal has this id."))
              : Effect.succeed({ review, proposal: review.proposal }),
        }),
      ),
    );

  /** The chosen concerns, each of which must exist and be in one of `states`. */
  const chosen = (
    proposal: AgentReviewProposal,
    ids: ReadonlyArray<AgentReviewConcernId>,
    states: ReadonlyArray<AgentReviewConcernState["type"]>,
    action: string,
  ) =>
    Effect.forEach(ids, (id) => {
      const concern = proposal.concerns.find((entry) => entry.id === id);
      if (concern === undefined) return Effect.fail(notFound(`No concern ${id} in this proposal.`));
      if (!states.includes(concern.state.type)) {
        return Effect.fail(
          invalid(
            `Concern ${id} is ${concern.state.type}; only ${states.join(" or ")} concerns can be ${action}.`,
          ),
        );
      }
      return Effect.succeed(concern);
    });

  /** Applies `change` to the latest proposal, retrying when another write got there first. */
  const writeLatest = Effect.fn("PullRequestReviewService.writeLatest")(function* (
    threadId: ThreadId,
    change: (proposal: AgentReviewProposal) => AgentReviewProposal | null,
  ) {
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      const review = Option.getOrUndefined(yield* store.getReview(threadId));
      if (review === undefined || review.proposal === null) return null;
      const next = change(review.proposal);
      if (next === null) return review.proposal;
      const written = { ...next, revision: review.proposal.revision + 1, updatedAt: yield* now };
      if (yield* store.writeProposal(threadId, written, review.proposal.revision)) return written;
    }
    return yield* new AgentReviewError({
      reason: "unavailable",
      message: "The review proposal kept changing; try again.",
    });
  });

  /**
   * Applies a write to the proposal at the expected revision; a different revision writes nothing
   * and returns the current proposal as stale. `act` may reach the host or start a thread, and
   * returns how to mark the proposal: once it has acted, a lost race re-marks the newer proposal
   * instead of dropping what was done.
   */
  const writeAt = Effect.fn("PullRequestReviewService.writeAt")(function* (
    input: { readonly proposalId: AgentReviewProposalId; readonly expectedRevision: number },
    act: (
      review: StoredReview,
      proposal: AgentReviewProposal,
    ) => Effect.Effect<
      {
        readonly mark: (proposal: AgentReviewProposal) => AgentReviewProposal;
        readonly acted: boolean;
      },
      AgentReviewError
    >,
  ) {
    const { review, proposal } = yield* requireReviewOfProposal(input.proposalId);
    if (proposal.revision !== input.expectedRevision) return { proposal, stale: true };
    if (proposal.state === "closed") return yield* invalid("This review proposal is closed.");
    const { mark, acted } = yield* act(review, proposal);
    const written = { ...mark(proposal), revision: proposal.revision + 1, updatedAt: yield* now };
    if (yield* store.writeProposal(review.threadId, written, proposal.revision)) {
      return { proposal: written, stale: false };
    }
    if (acted) {
      const remarked = yield* writeLatest(review.threadId, mark);
      if (remarked !== null) return { proposal: remarked, stale: false };
    }
    const current = yield* requireReviewOfProposal(input.proposalId);
    return { proposal: current.proposal, stale: true };
  });

  const withConcernState =
    (
      ids: ReadonlyArray<AgentReviewConcernId>,
      state: (concern: AgentReviewConcern) => AgentReviewConcernState,
    ) =>
    (proposal: AgentReviewProposal): AgentReviewProposal => ({
      ...proposal,
      concerns: proposal.concerns.map((concern) =>
        ids.includes(concern.id) ? { ...concern, state: state(concern) } : concern,
      ),
    });

  const start: PullRequestReviewServiceShape["start"] = Effect.fn("PullRequestReviewService.start")(
    function* (input) {
      const project = yield* ports.project(input.projectId);
      const modelSelection = project.modelSelection;
      if (modelSelection === undefined) {
        return yield* invalid(
          "No model can run this review: choose an Agent review model or a default model the project allows.",
        );
      }
      const threadId = ThreadId.make(yield* crypto.uuidV4());
      const ref: PullRequestRef = {
        projectId: input.projectId,
        ...(input.host === undefined ? {} : { host: input.host }),
        repository: input.repository,
        number: input.number,
      };
      const head = yield* ports.head(ref);
      const checkout = yield* ports.checkout({
        workspaceRoot: project.workspaceRoot,
        number: input.number,
        threadId,
      });
      // A later review after new commits reads only what the earlier one did not.
      const earlier = Option.getOrUndefined(
        yield* store.latestProposed({
          projectId: input.projectId,
          repository: input.repository,
          number: input.number,
        }),
      );
      const reviewedSha = earlier?.proposal?.pullRequest.headSha ?? null;
      const sinceSha = reviewedSha !== null && reviewedSha !== head.headSha ? reviewedSha : null;

      yield* store.insertReview({
        threadId,
        projectId: input.projectId,
        host: input.host ?? null,
        repository: input.repository,
        number: input.number,
        provider: head.provider,
        url: checkout.url,
        title: checkout.title,
        headBranch: checkout.headBranch,
        worktreePath: checkout.worktreePath,
        branch: checkout.branch,
        createdAt: yield* now,
        proposal: null,
      });
      const label = pullRequestLabel(head.provider, input.number);
      yield* ports
        .launch({
          threadId,
          projectId: input.projectId,
          title: reviewThreadTitle(head.provider, input.number),
          modelSelection,
          runtimeMode: project.runtimeMode,
          worktreePath: checkout.worktreePath,
          branch: checkout.branch,
          text: renderReviewPrompt({
            label,
            repository: input.repository,
            url: checkout.url,
            title: checkout.title,
            headBranch: checkout.headBranch,
            baseBranch: checkout.baseBranch,
            sinceSha,
            instructions: project.settings.instructions,
            checkCommands: project.settings.checkCommands,
          }),
        })
        .pipe(
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) ? Effect.void : store.deleteReview(threadId).pipe(Effect.ignore),
          ),
        );
      return { threadId };
    },
  );

  const get: PullRequestReviewServiceShape["get"] = (input) =>
    store
      .getReview(input.threadId)
      .pipe(
        Effect.map((review) => ({ proposal: Option.getOrUndefined(review)?.proposal ?? null })),
      );

  const propose: PullRequestReviewServiceShape["propose"] = Effect.fn(
    "PullRequestReviewService.propose",
  )(function* (input) {
    const review = Option.getOrUndefined(yield* store.getReview(input.threadId));
    if (review === undefined) {
      return yield* invalid(
        "This thread is not a pull request review. Only a thread started as an Agent review can propose one.",
      );
    }
    const current = review.proposal;
    if (current?.state === "closed") return yield* invalid("This review proposal is closed.");
    const kept = current === null ? [] : current.concerns.filter((concern) => !isProposed(concern));
    if (kept.length + input.concerns.length > AGENT_REVIEW_CONCERNS_MAX) {
      return yield* invalid(
        `A review holds at most ${AGENT_REVIEW_CONCERNS_MAX} concerns and ${kept.length} are kept from before: propose at most ${AGENT_REVIEW_CONCERNS_MAX - kept.length}.`,
      );
    }
    const project = yield* ports.project(review.projectId);
    const concerns: Array<AgentReviewConcern> = [...kept];
    for (const concern of input.concerns) {
      concerns.push({
        id: AgentReviewConcernId.make(yield* crypto.uuidV4()),
        severity: concern.severity,
        file: concern.file.trim(),
        line: concern.line,
        side: concern.side,
        body: concern.body.trim(),
        ...(concern.suggestedFix === undefined || concern.suggestedFix.trim() === ""
          ? {}
          : { suggestedFix: concern.suggestedFix.trim() }),
        state: { type: "proposed" },
      });
    }
    // The project's blocking severities decide the verdict a concern at them proposes.
    const blocks = input.concerns.some((concern) =>
      project.settings.blockingSeverities.includes(concern.severity),
    );
    const timestamp = yield* now;
    const proposal: AgentReviewProposal = {
      id: current?.id ?? AgentReviewProposalId.make(yield* crypto.uuidV4()),
      threadId: review.threadId,
      pullRequest: {
        environmentId: yield* ports.environmentId,
        projectId: review.projectId,
        repository: review.repository,
        number: review.number,
        headSha: input.headSha.trim(),
      },
      verdict: blocks ? "request-changes" : input.verdict,
      summary: input.summary.trim(),
      checks: input.checks.map((check) => ({ ...check, name: check.name.trim() })),
      notVerified: input.notVerified.map((entry) => entry.trim()).filter((entry) => entry !== ""),
      concerns,
      revision: current === null ? 0 : current.revision + 1,
      state: "open",
      createdAt: current?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };
    const written = yield* store.writeProposal(
      review.threadId,
      proposal,
      current === null ? null : current.revision,
    );
    if (!written) {
      return yield* new AgentReviewError({
        reason: "unavailable",
        message: "The owner changed this review while you proposed it; call the tool again.",
      });
    }
    return { proposal, kept: kept.length };
  });

  const edit: PullRequestReviewServiceShape["edit"] = (input) =>
    writeAt(input, (_review, proposal) =>
      Effect.gen(function* () {
        const { concern } = input;
        const [stored] =
          concern === undefined
            ? []
            : yield* chosen(proposal, [concern.id], ["proposed", "discarded"], "edited");
        const mark = (latest: AgentReviewProposal): AgentReviewProposal => ({
          ...latest,
          ...(input.verdict === undefined ? {} : { verdict: input.verdict }),
          ...(input.summary === undefined ? {} : { summary: input.summary }),
          concerns:
            concern === undefined || stored === undefined
              ? latest.concerns
              : latest.concerns.map((entry) => {
                  if (entry.id !== concern.id) return entry;
                  const { suggestedFix, ...fields } = concern;
                  const { suggestedFix: storedFix, ...rest } = entry;
                  const fix = suggestedFix === undefined ? storedFix : (suggestedFix ?? undefined);
                  return {
                    ...rest,
                    ...fields,
                    ...(fix === undefined ? {} : { suggestedFix: fix }),
                  };
                }),
        });
        return { mark, acted: false };
      }),
    );

  const setDiscarded: PullRequestReviewServiceShape["setDiscarded"] = (input) =>
    writeAt(input, (_review, proposal) =>
      chosen(
        proposal,
        input.concernIds,
        [input.discarded ? "proposed" : "discarded"],
        input.discarded ? "discarded" : "restored",
      ).pipe(
        Effect.as({
          mark: withConcernState(input.concernIds, () => ({
            type: input.discarded ? "discarded" : "proposed",
          })),
          acted: false,
        }),
      ),
    );

  /**
   * Where each line concern is on the current head. A head that moved since the review carries
   * each line through the commits since; a line one of them changed refuses the post.
   */
  const placeOnHead = Effect.fn("PullRequestReviewService.placeOnHead")(function* (
    ref: PullRequestRef,
    reviewedSha: string,
    concerns: ReadonlyArray<AgentReviewConcern>,
  ) {
    const placed = new Map<AgentReviewConcern, TrackedLine>(
      concerns.flatMap((concern) =>
        concern.line === null ? [] : [[concern, { path: concern.file, line: concern.line }]],
      ),
    );
    const head = yield* ports.head(ref);
    if (placed.size === 0 || head.headSha === null || head.headSha === reviewedSha) {
      return { placed, headSha: head.headSha ?? reviewedSha };
    }
    const commits = yield* ports.commits(ref);
    const reviewedAt = commits.findIndex((oid) => oid === reviewedSha);
    if (reviewedAt === -1) {
      return yield* invalid(
        `The pull request's head moved from the reviewed ${reviewedSha} to ${head.headSha}, and the reviewed commit is no longer on it, so its lines cannot be traced. Review it again.`,
      );
    }
    for (const commit of commits.slice(reviewedAt + 1)) {
      let cursor: string | undefined;
      const pages: Array<string> = [];
      for (let page = 0; page < DIFF_PAGES; page += 1) {
        const diff = yield* ports.diff(ref, { commit, cursor });
        pages.push(diff.patch);
        if (diff.nextCursor === null) break;
        cursor = diff.nextCursor;
      }
      const patch = pages.join("\n");
      for (const [concern, tracked] of placed) {
        // A line on the removed side reads the base, which the pull request's commits leave alone.
        if (concern.side === "left") continue;
        const next = lineAfterCommit(patch, tracked);
        if (next === null) {
          return yield* invalid(
            `The pull request's head moved from the reviewed ${reviewedSha} to ${head.headSha}, and ${concern.file} line ${concern.line} changed since. Discard that concern or review the pull request again.`,
          );
        }
        placed.set(concern, next);
      }
    }
    return { placed, headSha: head.headSha };
  });

  const post: PullRequestReviewServiceShape["post"] = (input) =>
    writeAt(input, (review, proposal) =>
      Effect.gen(function* () {
        const concerns = yield* chosen(proposal, input.concernIds, ["proposed"], "posted");
        const ref = refOf(review);
        const { placed, headSha } = yield* placeOnHead(ref, proposal.pullRequest.headSha, concerns);

        const positions = new Map<AgentReviewConcernId, PullRequestReviewCommentDraft>();
        let cursor: string | undefined;
        for (let page = 0; page < DIFF_PAGES && positions.size < placed.size; page += 1) {
          const diff = yield* ports.diff(ref, { cursor });
          for (const [concern, tracked] of placed) {
            if (positions.has(concern.id)) continue;
            const position = reviewPositionInPatch(
              diff.patch,
              tracked.path,
              tracked.line,
              concern.side === "left" ? "old" : "new",
            );
            if (position === null) continue;
            positions.set(concern.id, {
              path: tracked.path,
              position,
              body: renderConcernComment(concern),
            });
          }
          if (diff.nextCursor === null) break;
          cursor = diff.nextCursor;
        }
        for (const [concern, tracked] of placed) {
          if (!positions.has(concern.id)) {
            return yield* invalid(
              `${tracked.path} line ${tracked.line} is not in the pull request's diff, so concern ${concern.id} cannot be posted on it.`,
            );
          }
        }

        const wholeFile = concerns.filter((concern) => concern.line === null);
        yield* ports.submitReview({
          ...ref,
          expectedHeadSha: headSha,
          verdict: proposal.verdict,
          body: renderReviewBody(proposal.summary, wholeFile),
          comments: concerns.flatMap((concern) => {
            const draft = positions.get(concern.id);
            return draft === undefined ? [] : [draft];
          }),
        });

        // The host has the review by now: a failed read only costs the comment links.
        const threads = yield* ports
          .reviewThreads(ref)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<never> => []));
        const urlOf = (concern: AgentReviewConcern) => {
          const draft = positions.get(concern.id);
          if (draft === undefined) return review.url;
          const body = draft.body.trim();
          const comment = threads
            .filter((thread) => thread.path === draft.path)
            .flatMap((thread) => thread.comments)
            .findLast((entry) => entry.body.trim() === body);
          return comment?.url ?? review.url;
        };
        return {
          mark: withConcernState(input.concernIds, (concern) => ({
            type: "posted",
            url: urlOf(concern),
          })),
          acted: true,
        };
      }),
    );

  const fix: PullRequestReviewServiceShape["fix"] = (input) =>
    writeAt(input, (review, proposal) =>
      Effect.gen(function* () {
        const concerns = yield* chosen(proposal, input.concernIds, ["proposed"], "fixed");
        const project = yield* ports.project(review.projectId);
        if (project.modelSelection === undefined) {
          return yield* invalid(
            "No model can run the fix: choose an Agent review model or a default model the project allows.",
          );
        }
        const threadId = ThreadId.make(yield* crypto.uuidV4());
        yield* store.insertFix({
          threadId,
          reviewThreadId: review.threadId,
          startCommit: yield* ports.headCommit(review.worktreePath),
          createdAt: yield* now,
        });
        yield* ports
          .launch({
            threadId,
            projectId: review.projectId,
            title: fixThreadTitle(review.provider, review.number),
            modelSelection: project.modelSelection,
            runtimeMode: project.runtimeMode,
            worktreePath: review.worktreePath,
            branch: review.branch,
            text: renderFixPrompt({
              label: pullRequestLabel(review.provider, review.number),
              url: review.url,
              title: review.title,
              headBranch: review.headBranch,
              concerns,
            }),
          })
          .pipe(
            Effect.onExit((exit) =>
              Exit.isSuccess(exit) ? Effect.void : store.deleteFix(threadId).pipe(Effect.ignore),
            ),
          );
        return {
          mark: withConcernState(input.concernIds, () => ({ type: "fixing", threadId })),
          acted: true,
        };
      }),
    );

  const close: PullRequestReviewServiceShape["close"] = Effect.fn("PullRequestReviewService.close")(
    function* (input) {
      const { review, proposal } = yield* requireReviewOfProposal(input.proposalId);
      const closed = yield* writeLatest(review.threadId, (proposal) =>
        proposal.state === "closed" ? null : { ...proposal, state: "closed" },
      );
      yield* ports.settle(review.threadId);
      // A fix thread works in this worktree, and a later review of the pull request reuses it.
      const fixes = yield* store.fixesOf(review.threadId);
      const others = yield* store.reviewsOnWorktree(review.worktreePath);
      const sharing = [
        ...fixes.map((entry) => entry.threadId),
        ...others.filter((threadId) => threadId !== review.threadId),
      ];
      const open = yield* Effect.forEach(sharing, (threadId) => ports.threadOpen(threadId));
      if (!open.some(Boolean)) {
        const project = yield* ports.project(review.projectId);
        yield* ports.removeWorktree({
          workspaceRoot: project.workspaceRoot,
          worktreePath: review.worktreePath,
        });
      }
      return closed ?? proposal;
    },
  );

  const runEnded: PullRequestReviewServiceShape["runEnded"] = Effect.fn(
    "PullRequestReviewService.runEnded",
  )(function* (threadId) {
    const entry = Option.getOrUndefined(yield* store.getFix(threadId));
    if (entry === undefined) return;
    const review = Option.getOrUndefined(yield* store.getReview(entry.reviewThreadId));
    if (review === undefined) return;
    const commit = yield* ports.headCommit(review.worktreePath);
    if (commit === null || commit === entry.startCommit) return;
    yield* writeLatest(review.threadId, (proposal) => {
      const fixing = (concern: AgentReviewConcern) =>
        concern.state.type === "fixing" && concern.state.threadId === threadId;
      if (!proposal.concerns.some(fixing)) return null;
      return {
        ...proposal,
        concerns: proposal.concerns.map((concern) =>
          fixing(concern) ? { ...concern, state: { type: "fixed", commit } as const } : concern,
        ),
      };
    });
  });

  return {
    start,
    get,
    propose,
    edit,
    setDiscarded,
    post,
    fix,
    close,
    runEnded,
  } satisfies PullRequestReviewServiceShape;
});

export const layer = Layer.effect(PullRequestReviewService, make);
