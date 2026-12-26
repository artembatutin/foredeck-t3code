import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  FactoryDeliveryStatus,
  type FactoryReviewSummary,
  type FactoryVerifyReceipt,
} from "@t3tools/contracts/fd/factory";
import { describe, expect, it } from "vite-plus/test";

import { carriesAiAttribution, namesAiTool } from "../git/publishedText.ts";
import { transitionComment } from "./comments.ts";
import { advance } from "./engine.ts";
import { queuedDeliveryState } from "./state.ts";
import type { FactoryBlock, FactoryDeliveryState, FactoryEvent } from "./state.ts";

const author = ThreadId.make("thread-author");
const reviewer = ThreadId.make("thread-reviewer");
const headSha = "a".repeat(40);
const tree = "c".repeat(40);

const receipt: FactoryVerifyReceipt = {
  version: 1,
  headSha,
  tree,
  startedAt: "2026-10-24T10:00:00.000Z",
  finishedAt: "2026-10-24T10:01:00.000Z",
  code: 0,
  timedOut: false,
  durationMs: 60_000,
  command: { executable: "vp", args: ["test", "run"] },
  settingsHash: "settings-1",
  platform: "darwin-arm64",
  logPath: "/t3/userdata/fd-factory/delivery-1/verify-1.log",
  outputHash: "output-1",
};

const summary: FactoryReviewSummary = {
  headSha,
  verdict: "changes-required",
  blocking: true,
  findings: { high: 1, medium: 0, low: 2 },
  reviewedAt: "2026-10-24T10:05:00.000Z",
};

const pullRequest = {
  number: 7,
  url: "https://github.com/acme/alpha/pull/7",
  headBranch: "work/fd-aaaaaa-add-export",
};

/** A delivery that has verified its commit, with its author and reviewer threads. */
const delivery: FactoryDeliveryState = {
  ...queuedDeliveryState({ branch: "work/fd-aaaaaa-add-export", baseRef: "HEAD" }),
  stage: "review",
  worktreePath: "/worktrees/fd-aaaaaa",
  baseline: "b".repeat(40),
  threads: { author, reviewer },
  receipts: [receipt],
};

const verifyFailed: FactoryBlock = { reason: "verify_failed" };

/** The delivery in `status`, with what that status records. */
const inStatus = (
  status: FactoryDeliveryStatus,
  block: FactoryBlock = verifyFailed,
): FactoryDeliveryState => ({
  ...delivery,
  status,
  block: status === "blocked" ? block : null,
  pullRequest: status === "pr_open" ? pullRequest : null,
});

/** A child delivery in `status`: a child's approval opens no pull request of its own. */
const childIn = (status: FactoryDeliveryStatus): FactoryDeliveryState => ({
  ...inStatus(status),
  kind: "child",
});

const COMMENTED: ReadonlySet<FactoryDeliveryStatus> = new Set([
  "blocked",
  "waiting",
  "approved",
  "pr_open",
  "cancelled",
  "done",
]);

/** One block of every reason, with facts that are safe to publish. */
const everyBlock = {
  run_ended: {
    reason: "run_ended",
    threadId: author,
    runId: RunId.make("run-1"),
    runStatus: "failed",
  },
  thread_deleted: { reason: "thread_deleted", threadId: reviewer },
  effect_failed: {
    reason: "effect_failed",
    effect: { id: 3, type: "run_command", stage: "verify" },
    detail: "Factory could not run the verify command (FactoryVerifyRunError).",
  },
  unsettled: {
    reason: "unsettled",
    problems: [
      "Worktree has uncommitted or untracked changes.",
      "No commit was added since the baseline.",
    ],
  },
  verify_failed: verifyFailed,
  repeated_failure: { reason: "repeated_failure", stage: "review" },
  receipt_refused: { reason: "receipt_refused", refusals: ["head_changed", "tree_dirty"] },
  unsupported_stage: { reason: "unsupported_stage", stage: "integrate" },
  review_changes_required: { reason: "review_changes_required", summary },
  code_changed: { reason: "code_changed", changes: ["head_changed"] },
  invalid_submission: {
    reason: "invalid_submission",
    problems: ["acceptance[0].paths[0] does not exist in the worktree."],
  },
  plan_empty: { reason: "plan_empty", note: "The export already ships in the settings menu." },
  watch_ended: { reason: "watch_ended" },
  follow_through_exhausted: {
    reason: "follow_through_exhausted",
    rounds: 3,
    report: "checks failed",
  },
  record_mismatch: {
    reason: "record_mismatch",
    expected: { headSha, tree },
    actual: { headSha: "d".repeat(40), tree, clean: false },
    differences: ["head_changed", "not_reviewed", "tree_dirty"],
  },
  allowance_exhausted: {
    reason: "allowance_exhausted",
    allowance: "fix",
    used: 2,
    approved: 2,
    problems: [],
  },
  reviewed_refused: { reason: "reviewed_refused", detail: "The review no longer holds." },
  merge_conflict: { reason: "merge_conflict", files: ["src/a.ts"] },
  pull_request_closed: {
    reason: "pull_request_closed",
    merged: [{ repository: "api", number: 7 }],
    closed: [{ repository: "web", number: 8 }],
  },
  done_refused: { reason: "done_refused", summary },
  owner_decision: {
    reason: "owner_decision",
    role: "author",
    threadId: author,
    questions: ["Which crash reporter should the app use?"],
  },
} satisfies {
  readonly [Reason in FactoryBlock["reason"]]: Extract<FactoryBlock, { reason: Reason }>;
};

/** The `MENTION` check the comments make, which a published body must never match. */
const MENTION = /(?<![\w@])@[A-Za-z0-9]/;

const blockedText = (reason: string) =>
  `Factory is blocked on this item and needs you. ${reason} Resume or cancel the delivery in Foredeck.`;

describe("transitionComment", () => {
  it("comments on entering blocked, waiting, approved, pr_open, cancelled or done from any other status, and on nothing else", () => {
    for (const from of FactoryDeliveryStatus.literals) {
      for (const to of FactoryDeliveryStatus.literals) {
        const comment = transitionComment(inStatus(from), childIn(to));
        if (from !== to && COMMENTED.has(to)) {
          expect(comment?.status, `${from} -> ${to}`).toBe(to);
        } else {
          expect(comment, `${from} -> ${to}`).toBeUndefined();
        }
      }
    }
  });

  it("does not comment when a blocked delivery blocks again for another reason", () => {
    const deleted = inStatus("blocked", everyBlock.thread_deleted);
    expect(transitionComment(inStatus("blocked"), deleted)).toBeUndefined();
  });

  it("renders each comment from its fixed template", () => {
    expect(transitionComment(inStatus("running"), inStatus("blocked"))).toEqual({
      status: "blocked",
      body: blockedText("Verify failed with no fix round left."),
    });
    expect(
      transitionComment(inStatus("running"), inStatus("blocked", everyBlock.thread_deleted)),
    ).toEqual({ status: "blocked", body: blockedText("The reviewer thread was deleted.") });
    expect(transitionComment(inStatus("running"), inStatus("waiting"))).toEqual({
      status: "waiting",
      body: "Factory is waiting for your decision on this item in Foredeck.",
    });
    expect(transitionComment(inStatus("running"), childIn("approved"))).toEqual({
      status: "approved",
      body: "Factory approved commit aaaaaaa for this item after verify and review.",
    });
    expect(transitionComment(inStatus("approved"), inStatus("pr_open"))).toEqual({
      status: "pr_open",
      body: "Factory approved commit aaaaaaa for this item after verify and review and opened pull request #7 https://github.com/acme/alpha/pull/7.",
    });
    expect(transitionComment(inStatus("pr_open"), { ...inStatus("done"), pullRequest })).toEqual({
      status: "done",
      body: "Pull request #7 https://github.com/acme/alpha/pull/7 for this item was merged, and Factory is done with it.",
    });
    // A child has no pull request of its own.
    expect(transitionComment(inStatus("approved"), inStatus("done"))?.body).toBe(
      "The work for this item was merged, and Factory is done with it.",
    );
  });

  it("posts one comment when a single delivery is approved and opens its pull request", () => {
    const approved = inStatus("approved");
    expect(transitionComment(inStatus("running"), approved)).toBeUndefined();
    expect(transitionComment(approved, inStatus("pr_open"))).toEqual({
      status: "pr_open",
      body: "Factory approved commit aaaaaaa for this item after verify and review and opened pull request #7 https://github.com/acme/alpha/pull/7.",
    });
    // A parent opens its own pull request too.
    const parent = { ...approved, kind: "parent" } as const;
    expect(transitionComment(inStatus("running"), parent)).toBeUndefined();
  });

  it("posts one comment for a follow-through or refresh round that updates the pull request", () => {
    const followThrough = { ...inStatus("approved"), pullRequest };
    expect(
      transitionComment({ ...inStatus("running"), pullRequest }, followThrough),
    ).toBeUndefined();
    const refreshing = {
      ...inStatus("running"),
      pullRequest,
      refresh: { base: "d".repeat(40), branch: "main" },
    };
    expect(transitionComment(refreshing, followThrough)).toBeUndefined();
    expect(transitionComment(followThrough, inStatus("pr_open"))).toEqual({
      status: "pr_open",
      body: "Factory approved commit aaaaaaa for this item after verify and review and updated pull request #7 https://github.com/acme/alpha/pull/7.",
    });
  });

  describe("after a refresh round brought the base in", () => {
    const merged = "e".repeat(40);
    const review = (reviewed: string, left = false) => ({
      round: 0,
      source: "mcp" as const,
      summary: {
        ...summary,
        headSha: reviewed,
        verdict: "pass" as const,
        blocking: false,
        findings: { high: 0, medium: 0, low: 0 },
      },
      evidencePath: "/t3/userdata/fd-factory/delivery-1/review-1.json",
      ...(left
        ? {
            details: {
              findings: [],
              criteria: [
                {
                  criterion: 1,
                  status: "untested" as const,
                  detail: "Needs a real phone",
                  leftFor: "owner" as const,
                },
              ],
              missingEvidence: [],
              omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
            },
          }
        : {}),
    });
    const refreshed = (
      left = false,
      url = pullRequest.url,
    ): [FactoryDeliveryState, FactoryDeliveryState] => {
      const receipts = [receipt, { ...receipt, headSha: merged }];
      const reviews = [review(headSha, left)];
      return [
        { ...inStatus("approved"), pullRequest: { ...pullRequest, url }, receipts, reviews },
        { ...inStatus("pr_open"), pullRequest: { ...pullRequest, url }, receipts, reviews },
      ];
    };

    it("says the base was brought in and the merge commit verified, without claiming a review", () => {
      const body = transitionComment(...refreshed())?.body;
      expect(body).toBe(
        "Factory brought the base branch into this item's branch, verified commit eeeeeee and updated pull request #7 https://github.com/acme/alpha/pull/7.",
      );
      expect(body).not.toContain("after verify and review");
    });

    it("does not repeat what review left for the owner", () => {
      const [before, after] = refreshed(true);
      // The first note of the delivery says what was left.
      expect(
        transitionComment(
          { ...before, pullRequest: null, receipts: [receipt] },
          {
            ...after,
            receipts: [receipt],
          },
        )?.body,
      ).toContain("Left for you to check: criterion 1: Needs a real phone.");
      expect(transitionComment(before, after)?.body).not.toContain("Left for you to check");
    });

    it("drops the url when it cannot be published", () => {
      expect(
        transitionComment(...refreshed(false, "https://github.com/acme/claude-tools/pull/7"))?.body,
      ).toBe(
        "Factory brought the base branch into this item's branch, verified commit eeeeeee and updated pull request #7.",
      );
    });

    it("keeps the approval when the last review judged the last receipt's commit", () => {
      const reviews = [review(headSha)];
      expect(
        transitionComment(
          { ...inStatus("approved"), pullRequest, reviews },
          { ...inStatus("pr_open"), reviews },
        )?.body,
      ).toBe(
        "Factory approved commit aaaaaaa for this item after verify and review and updated pull request #7 https://github.com/acme/alpha/pull/7.",
      );
    });
  });

  it("posts the blocked comment, and no approval, when the pull request cannot be opened", () => {
    const approved = inStatus("approved");
    expect(transitionComment(inStatus("running"), approved)).toBeUndefined();
    const failed = inStatus("blocked", {
      reason: "effect_failed",
      effect: { id: 7, type: "open_pr" },
      detail: "Factory could not open the pull request (FactoryPullRequestError).",
    });
    const comment = transitionComment(approved, failed);
    expect(comment?.status).toBe("blocked");
    expect(comment?.body).toMatch(
      /^Factory is blocked on this item and needs you\. Factory could not open the pull request/,
    );
  });

  it("names no AI agent, model or provider and carries no attribution in any rendered text", () => {
    const rendered = [
      ...Object.values(everyBlock).map(
        (block) => transitionComment(inStatus("running"), inStatus("blocked", block))?.body,
      ),
      ...(["waiting", "approved", "pr_open", "done"] as const).map(
        (status) => transitionComment(inStatus("running"), childIn(status))?.body,
      ),
      // What a delivery stored without a receipt or pull request would render.
      transitionComment(inStatus("running"), { ...childIn("approved"), receipts: [] })?.body,
      transitionComment(inStatus("approved"), { ...inStatus("pr_open"), pullRequest: null })?.body,
      transitionComment(inStatus("approved"), { ...inStatus("pr_open"), receipts: [] })?.body,
    ];
    for (const body of rendered) {
      expect(body).toBeDefined();
      expect(namesAiTool(body ?? ""), body).toBe(false);
      expect(carriesAiAttribution(body ?? ""), body).toBe(false);
    }
  });

  it("drops only the facts that would name an AI tool or carry attribution", () => {
    const blockedBy = (block: FactoryBlock) =>
      transitionComment(inStatus("running"), inStatus("blocked", block))?.body;
    // Each unsafe fact goes, and the reason's fixed text stays.
    for (const problem of [
      'Commit 0123456789ab subject is not a Conventional Commit: "Update readme with Claude".',
      'Commit 0123456789ab subject is not a Conventional Commit: "Add export Generated-by: bot".',
      'Worktree is on branch "copilot/fix"; expected "work/fd-aaaaaa".',
    ]) {
      expect(blockedBy({ reason: "unsettled", problems: [problem] }), problem).toBe(
        blockedText("The branch does not settle."),
      );
    }
    expect(
      blockedBy({
        reason: "invalid_submission",
        problems: ['findings[0].detail quotes "co-authored-by: an AI assistant".'],
      }),
    ).toBe(blockedText("The reviewer's submission was invalid again."));
    expect(
      blockedBy({
        reason: "effect_failed",
        effect: {
          id: 4,
          type: "launch_thread",
          role: "reviewer",
          workspace: { type: "existing_worktree", worktreePath: "/worktrees/fd-aaaaaa" },
        },
        detail: "Factory could not launch the reviewer thread (Gemini).",
      }),
    ).toBe(blockedText("Factory could not complete a step."));
    // A safe fact stays: an address is not a mention.
    expect(
      blockedBy({
        reason: "unsettled",
        problems: ['Worktree is on branch "ada@home"; expected "main".'],
      }),
    ).toBe(
      blockedText('The branch does not settle: Worktree is on branch "ada@home"; expected "main".'),
    );

    const repository = { ...pullRequest, url: "https://github.com/acme/claude-tools/pull/7" };
    expect(
      transitionComment(inStatus("approved"), { ...inStatus("pr_open"), pullRequest: repository }),
    ).toEqual({
      status: "pr_open",
      body: "Factory approved commit aaaaaaa for this item after verify and review and opened pull request #7.",
    });
    expect(
      transitionComment(inStatus("pr_open"), { ...inStatus("done"), pullRequest: repository }),
    ).toEqual({
      status: "done",
      body: "Pull request #7 for this item was merged, and Factory is done with it.",
    });
  });

  it("keeps the owner's questions that quote a scoped package, with their mentions inert", () => {
    const questions = [
      "Should the app keep @posthog/react-native-plugin for crash reports?",
      "Can @posthog/react-native-plugin be pinned to 4.x?",
    ];
    const body = transitionComment(
      inStatus("running"),
      inStatus("blocked", { ...everyBlock.owner_decision, questions }),
    )?.body;
    expect(body).toBe(
      blockedText(
        [
          "The author needs your decision to go on:",
          "- Should the app keep @\u200bposthog/react-native-plugin for crash reports?",
          "- Can @\u200bposthog/react-native-plugin be pinned to 4.x?",
          "Reply in the author's thread to answer, or comment on the item and Resume.",
        ].join("\n"),
      ),
    );
    expect(body).not.toMatch(MENTION);
  });

  it("makes a mention inert in any block's free text instead of dropping it", () => {
    const body = transitionComment(
      inStatus("running"),
      inStatus("blocked", {
        reason: "unsettled",
        problems: ['Commit 0123456789ab subject is not a Conventional Commit: "Thanks @octocat".'],
      }),
    )?.body;
    expect(body).toBe(
      blockedText(
        'The branch does not settle: Commit 0123456789ab subject is not a Conventional Commit: "Thanks @\u200boctocat".',
      ),
    );
    expect(body).not.toMatch(MENTION);
  });

  it("drops only the owner's question that names an AI tool and says one was left out", () => {
    const body = transitionComment(
      inStatus("running"),
      inStatus("blocked", {
        ...everyBlock.owner_decision,
        questions: [
          "Should the review use Claude for the second pass?",
          "Which crash reporter should the app use?",
        ],
      }),
    )?.body;
    expect(body).toBe(
      blockedText(
        [
          "The author needs your decision to go on:",
          "- Which crash reporter should the app use?",
          "Reply in the author's thread to answer, or comment on the item and Resume. 1 question was left out here; the full list is in the delivery's thread.",
        ].join("\n"),
      ),
    );
  });

  it("says the owner's questions were left out when none can be published", () => {
    const body = transitionComment(
      inStatus("running"),
      inStatus("blocked", {
        ...everyBlock.owner_decision,
        questions: ["Should Copilot review it?", "Should Gemini review it?"],
      }),
    )?.body;
    expect(body).toContain(
      "2 questions were left out here; the full list is in the delivery's thread.",
    );
    expect(namesAiTool(body ?? "")).toBe(false);
  });

  it("drops only the unpublishable problems of any other block and says how many", () => {
    const body = transitionComment(
      inStatus("running"),
      inStatus("blocked", {
        reason: "unsettled",
        problems: [
          'Worktree is on branch "copilot/fix"; expected "work/fd-aaaaaa".',
          "No commit was added since the baseline.",
        ],
      }),
    )?.body;
    expect(body).toBe(
      blockedText(
        "The branch does not settle: No commit was added since the baseline. 1 problem was left out here; the full list is in the delivery's thread.",
      ),
    );
  });

  describe("when an unsettled block lifts", () => {
    const settledText =
      "The branch on this item settled after the author's later run, so Factory is carrying on with the delivery; nothing is needed from you.";
    const blockedOn = (block: FactoryBlock) => ({
      ...inStatus("blocked", block),
      stage: "author" as const,
    });
    const unsettled = blockedOn(everyBlock.unsettled);
    const branchSettled: FactoryEvent = { type: "branch.settled", threadId: author };
    const ownerResume: FactoryEvent = {
      type: "resume",
      check: {
        deletedThreads: [],
        unrecordedAuthorRunEnded: false,
        worktree: {
          settle: { status: "settled" },
          commit: { headSha, tree },
          approvedSha: null,
        },
      },
    };
    const through = (before: FactoryDeliveryState, event: FactoryEvent) => {
      const after = advance(before, event).delivery;
      expect(after.status).toBe("running");
      return transitionComment(before, after, event);
    };

    it("says the branch settled and Factory carries on when the author's later run settled it", () => {
      const comment = through(unsettled, branchSettled);
      expect(comment).toEqual({ status: "running", body: settledText });
      expect(namesAiTool(settledText) || carriesAiAttribution(settledText)).toBe(false);
      expect(settledText).not.toMatch(MENTION);
    });

    it("writes no note when the owner resumes the same block", () => {
      expect(through(unsettled, ownerResume)).toBeUndefined();
    });

    it("writes no note when a delivery blocked for another reason goes on", () => {
      const resumed = Object.values(everyBlock).filter((block) => {
        if (block.reason === "unsettled") return false;
        const before = blockedOn(block);
        const after = advance(before, ownerResume).delivery;
        if (after.status !== "running") return false;
        expect(transitionComment(before, after, ownerResume), block.reason).toBeUndefined();
        // Only an unsettled block is lifted by a settled branch.
        expect(transitionComment(before, after, branchSettled), block.reason).toBeUndefined();
        return true;
      });
      expect(resumed.length).toBeGreaterThan(5);
    });
  });
});
