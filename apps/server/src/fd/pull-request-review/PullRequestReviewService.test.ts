import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type PullRequestSubmitReviewInput } from "@t3tools/contracts/pullRequest";
import type { AgentReviewProposal, AgentReviewSettings } from "@t3tools/contracts/fd/agent-review";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ReviewMigrations from "./persistence/ReviewMigrations.ts";
import * as ReviewStore from "./persistence/ReviewStore.ts";
import { REVIEW_PROTOCOL } from "./protocol.ts";
import {
  type ProposedConcern,
  PullRequestReviewService,
  layer as serviceLayer,
} from "./PullRequestReviewService.ts";
import { type ReviewLaunch, ReviewPorts } from "./ReviewPorts.ts";

const projectId = ProjectId.make("project-review");
const workspaceRoot = "/home/user/app";
const worktreePath = "/home/user/.t3/worktrees/app/mr-12";
const reviewedSha = "aaa111";
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };

const PR_PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,5 @@",
  " one",
  "+two",
  "+three",
  " four",
  " five",
].join("\n");

/** A test double of everything a review reaches outside its store, with what it was asked. */
const makeWorld = (options?: { readonly settings?: Partial<AgentReviewSettings> }) => {
  const world = {
    headSha: reviewedSha as string | null,
    commits: [reviewedSha] as Array<string>,
    commitPatches: new Map<string, string>(),
    prPatch: PR_PATCH,
    worktreeHead: "c0ffee" as string | null,
    openThreads: new Set<string>(),
    /** The worktree each thread works in, as the thread projections record it. */
    threadWorktrees: new Map<string, string>(),
    launches: [] as Array<ReviewLaunch>,
    reviews: [] as Array<PullRequestSubmitReviewInput>,
    settled: [] as Array<ThreadId>,
    removed: [] as Array<string>,
  };
  const settings: AgentReviewSettings = {
    modelSelection: null,
    instructions: "Check the migrations twice.",
    checkCommands: "vp run typecheck\nvp test run src/a.test.ts",
    blockingSeverities: ["blocking"],
    ...options?.settings,
  };
  const ports = Layer.succeed(ReviewPorts, {
    environmentId: Effect.succeed(EnvironmentId.make("environment-1")),
    project: () =>
      Effect.succeed({ workspaceRoot, settings, modelSelection, runtimeMode: "full-access" }),
    checkout: () =>
      Effect.succeed({
        worktreePath,
        branch: "feature/export",
        title: "Export reports",
        url: "https://gitlab.example/acme/app/-/merge_requests/12",
        headBranch: "feature/export",
        baseBranch: "main",
      }),
    head: () => Effect.succeed({ headSha: world.headSha, provider: "gitlab" }),
    commits: () => Effect.succeed([...world.commits]),
    diff: (_ref, page) =>
      Effect.succeed({
        patch:
          page.commit === undefined ? world.prPatch : (world.commitPatches.get(page.commit) ?? ""),
        nextCursor: null,
      }),
    submitReview: (input) => Effect.sync(() => void world.reviews.push(input)),
    reviewThreads: () =>
      Effect.succeed(
        world.reviews.flatMap((review) =>
          review.comments.map((comment, index) => ({
            id: `thread-${index}`,
            path: comment.path,
            line: null,
            side: "right" as const,
            isResolved: false,
            isOutdated: false,
            comments: [
              {
                id: `comment-${index}`,
                author: null,
                body: comment.body,
                createdAt: "2026-12-09T10:00:00.000Z",
                url: `https://gitlab.example/note-${index}`,
              },
            ],
          })),
        ),
      ),
    launch: (input) =>
      Effect.sync(() => {
        world.launches.push(input);
        world.openThreads.add(input.threadId);
        world.threadWorktrees.set(input.threadId, input.worktreePath);
        return input.threadId;
      }),
    headCommit: () => Effect.sync(() => world.worktreeHead),
    openThreadsOnWorktree: (path) =>
      Effect.sync(() =>
        [...world.openThreads]
          .filter((threadId) => world.threadWorktrees.get(threadId) === path)
          .map((threadId) => ThreadId.make(threadId)),
      ),
    settle: (threadId) =>
      Effect.sync(() => {
        world.settled.push(threadId);
        world.openThreads.delete(threadId);
      }),
    removeWorktree: (input) => Effect.sync(() => void world.removed.push(input.worktreePath)),
  });
  const layer = serviceLayer.pipe(
    Layer.provide(ports),
    Layer.provide(ReviewStore.layer.pipe(Layer.provide(ReviewMigrations.layer))),
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provide(NodeCrypto.layer),
  );
  return { world, layer };
};

const concern = (overrides: Partial<ProposedConcern> = {}): ProposedConcern => ({
  severity: "should-fix",
  file: "src/a.ts",
  line: 2,
  side: "right",
  body: "Fails when the report is empty.",
  suggestedFix: "Return early on an empty report.",
  ...overrides,
});

const startAndPropose = (concerns: ReadonlyArray<ProposedConcern>) =>
  Effect.gen(function* () {
    const service = yield* PullRequestReviewService;
    const { threadId } = yield* service.start({
      projectId,
      repository: "acme/app",
      number: 12,
    });
    const { proposal } = yield* service.propose({
      threadId,
      headSha: reviewedSha,
      verdict: "comment",
      summary: "Mostly fine.",
      checks: [{ name: "vp run typecheck", result: "passed", note: "" }],
      notVerified: ["The mobile client."],
      concerns,
    });
    return { service, threadId, proposal };
  });

const ids = (proposal: AgentReviewProposal) => proposal.concerns.map((entry) => entry.id);

describe("PullRequestReviewService", () => {
  it.effect(
    "starts a review thread whose first message is the protocol, instructions, then commands",
    () => {
      const { world, layer } = makeWorld();
      return Effect.gen(function* () {
        const service = yield* PullRequestReviewService;
        const { threadId } = yield* service.start({
          projectId,
          repository: "acme/app",
          number: 12,
        });

        assert.lengthOf(world.launches, 1);
        const launch = world.launches[0]!;
        assert.strictEqual(launch.threadId, threadId);
        assert.strictEqual(launch.title, "Review !12");
        assert.strictEqual(launch.worktreePath, worktreePath);
        assert.deepStrictEqual(launch.modelSelection, modelSelection);
        const protocolAt = launch.text.indexOf(REVIEW_PROTOCOL);
        const instructionsAt = launch.text.indexOf("Check the migrations twice.");
        const commandsAt = launch.text.indexOf(
          "- `vp run typecheck`\n- `vp test run src/a.test.ts`",
        );
        assert.isAtLeast(protocolAt, 0);
        assert.isAbove(instructionsAt, protocolAt);
        assert.isAbove(commandsAt, instructionsAt);
        assert.include(launch.text, "pull_request_propose_review");
        assert.notInclude(launch.text, "Review only the commits since");
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("says when no check commands are configured", () => {
    const { world, layer } = makeWorld({ settings: { checkCommands: "", instructions: "" } });
    return Effect.gen(function* () {
      const service = yield* PullRequestReviewService;
      yield* service.start({ projectId, repository: "acme/app", number: 12 });
      const text = world.launches[0]!.text;
      assert.include(text, "## Check commands\nNone configured.");
    }).pipe(Effect.provide(layer));
  });

  it.effect("reviews only the commits since the last reviewed head when the head moved", () => {
    const { world, layer } = makeWorld();
    return Effect.gen(function* () {
      const { service } = yield* startAndPropose([concern()]);
      world.headSha = "bbb222";
      yield* service.start({ projectId, repository: "acme/app", number: 12 });
      const text = world.launches[1]!.text;
      assert.include(text, `Review only the commits since then: \`git diff ${reviewedSha}..HEAD\``);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a second proposal replaces only the concerns still proposed", () => {
    const { world, layer } = makeWorld();
    return Effect.gen(function* () {
      const { service, threadId, proposal } = yield* startAndPropose([
        concern({ body: "posted one" }),
        concern({ body: "fixing one", line: 3 }),
        concern({ body: "replaced one", line: 4 }),
      ]);
      const [posted, fixing, replaced] = ids(proposal);
      const afterPost = yield* service.post({
        proposalId: proposal.id,
        expectedRevision: proposal.revision,
        concernIds: [posted!],
      });
      const afterFix = yield* service.fix({
        proposalId: proposal.id,
        expectedRevision: afterPost.proposal.revision,
        concernIds: [fixing!],
      });
      assert.isFalse(afterFix.stale);

      const second = yield* service.propose({
        threadId,
        headSha: reviewedSha,
        verdict: "comment",
        summary: "Second look.",
        checks: [],
        notVerified: [],
        concerns: [concern({ body: "new one", line: 5 })],
      });
      const bodies = second.proposal.concerns.map((entry) => [entry.body, entry.state.type]);
      assert.deepStrictEqual(bodies, [
        ["posted one", "posted"],
        ["fixing one", "fixing"],
        ["new one", "proposed"],
      ]);
      assert.notInclude(ids(second.proposal), replaced);
      assert.strictEqual(second.kept, 2);
      assert.strictEqual(second.proposal.id, proposal.id);
      assert.strictEqual(second.proposal.summary, "Second look.");
      assert.lengthOf(world.reviews, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a blocking concern makes the proposed verdict request changes", () => {
    const { layer } = makeWorld();
    return Effect.gen(function* () {
      const { proposal } = yield* startAndPropose([concern({ severity: "blocking" })]);
      assert.strictEqual(proposal.verdict, "request-changes");
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses a proposal from a thread that is not a review", () => {
    const { layer } = makeWorld();
    return Effect.gen(function* () {
      const service = yield* PullRequestReviewService;
      const error = yield* service
        .propose({
          threadId: ThreadId.make("some-other-thread"),
          headSha: reviewedSha,
          verdict: "comment",
          summary: "x",
          checks: [],
          notVerified: [],
          concerns: [],
        })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "invalid_request");
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "posts the chosen concerns as one review and marks them with their comment urls",
    () => {
      const { world, layer } = makeWorld();
      return Effect.gen(function* () {
        const { service, proposal } = yield* startAndPropose([
          concern({ body: "first" }),
          concern({ body: "not chosen", line: 3 }),
          concern({ body: "whole file", line: null }),
        ]);
        const [first, notChosen, wholeFile] = ids(proposal);
        const result = yield* service.post({
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          concernIds: [first!, wholeFile!],
        });

        assert.lengthOf(world.reviews, 1);
        const review = world.reviews[0]!;
        assert.strictEqual(review.verdict, "comment");
        assert.strictEqual(review.expectedHeadSha, reviewedSha);
        assert.strictEqual(review.repository, "acme/app");
        assert.strictEqual(review.number, 12);
        assert.lengthOf(review.comments, 1);
        assert.strictEqual(review.comments[0]!.path, "src/a.ts");
        assert.deepStrictEqual(review.comments[0]!.position, { kind: "added", newLine: 2 });
        assert.include(review.comments[0]!.body, "first");
        assert.include(review.body, "Mostly fine.");
        assert.include(review.body, "whole file");
        assert.notInclude(review.body, "not chosen");

        const states = Object.fromEntries(
          result.proposal.concerns.map((entry) => [entry.id, entry.state]),
        );
        assert.deepStrictEqual(states[first!], {
          type: "posted",
          url: "https://gitlab.example/note-0",
        });
        assert.deepStrictEqual(states[wholeFile!], {
          type: "posted",
          url: "https://gitlab.example/acme/app/-/merge_requests/12",
        });
        assert.deepStrictEqual(states[notChosen!], { type: "proposed" });
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("refuses to post when the head moved and a chosen concern's line changed since", () => {
    const { world, layer } = makeWorld();
    return Effect.gen(function* () {
      const { service, proposal } = yield* startAndPropose([concern({ line: 2 })]);
      world.headSha = "bbb222";
      world.commits = [reviewedSha, "bbb222"];
      world.commitPatches.set(
        "bbb222",
        [
          "diff --git a/src/a.ts b/src/a.ts",
          "--- a/src/a.ts",
          "+++ b/src/a.ts",
          "@@ -1,3 +1,3 @@",
          " one",
          "-two",
          "+TWO",
          " three",
        ].join("\n"),
      );
      const error = yield* service
        .post({
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          concernIds: ids(proposal),
        })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "invalid_request");
      assert.include(error.message, "src/a.ts line 2 changed since");
      assert.lengthOf(world.reviews, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "posts on the moved line when the head moved but the chosen line did not change",
    () => {
      const { world, layer } = makeWorld();
      return Effect.gen(function* () {
        const { service, proposal } = yield* startAndPropose([concern({ line: 2 })]);
        world.headSha = "bbb222";
        world.commits = [reviewedSha, "bbb222"];
        world.commitPatches.set(
          "bbb222",
          [
            "diff --git a/src/a.ts b/src/a.ts",
            "--- a/src/a.ts",
            "+++ b/src/a.ts",
            "@@ -1,1 +1,2 @@",
            " one",
            "+zero",
          ].join("\n"),
        );
        world.prPatch = [
          "diff --git a/src/a.ts b/src/a.ts",
          "--- a/src/a.ts",
          "+++ b/src/a.ts",
          "@@ -1,3 +1,6 @@",
          " one",
          "+zero",
          "+two",
          "+three",
          " four",
          " five",
        ].join("\n");
        yield* service.post({
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          concernIds: ids(proposal),
        });
        assert.lengthOf(world.reviews, 1);
        assert.strictEqual(world.reviews[0]!.expectedHeadSha, "bbb222");
        assert.deepStrictEqual(world.reviews[0]!.comments[0]!.position, {
          kind: "added",
          newLine: 3,
        });
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("a stale revision writes nothing and posts nothing", () => {
    const { world, layer } = makeWorld();
    return Effect.gen(function* () {
      const { service, proposal } = yield* startAndPropose([concern()]);
      const result = yield* service.post({
        proposalId: proposal.id,
        expectedRevision: proposal.revision + 5,
        concernIds: ids(proposal),
      });
      assert.isTrue(result.stale);
      assert.lengthOf(world.reviews, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("fix starts one thread in the review's worktree with only the chosen concerns", () => {
    const { world, layer } = makeWorld();
    return Effect.gen(function* () {
      const { service, proposal } = yield* startAndPropose([
        concern({ body: "chosen concern" }),
        concern({ body: "left alone", line: 3 }),
      ]);
      const [chosen, left] = ids(proposal);
      const result = yield* service.fix({
        proposalId: proposal.id,
        expectedRevision: proposal.revision,
        concernIds: [chosen!],
      });

      assert.lengthOf(world.launches, 2);
      const fix = world.launches[1]!;
      assert.strictEqual(fix.worktreePath, worktreePath);
      assert.strictEqual(fix.branch, "feature/export");
      assert.include(fix.text, "chosen concern");
      assert.include(fix.text, "Return early on an empty report.");
      assert.notInclude(fix.text, "left alone");
      assert.include(fix.text, "commit your fix on this branch. Do not push.");

      const states = Object.fromEntries(
        result.proposal.concerns.map((entry) => [entry.id, entry.state]),
      );
      assert.deepStrictEqual(states[chosen!], { type: "fixing", threadId: fix.threadId });
      assert.deepStrictEqual(states[left!], { type: "proposed" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("marks fixing concerns fixed once the fix thread's run ends with a commit", () => {
    const { world, layer } = makeWorld();
    return Effect.gen(function* () {
      const { service, threadId, proposal } = yield* startAndPropose([concern()]);
      yield* service.fix({
        proposalId: proposal.id,
        expectedRevision: proposal.revision,
        concernIds: ids(proposal),
      });
      const fixThread = world.launches[1]!.threadId;

      // A run that ends without a commit leaves it fixing.
      yield* service.runEnded(fixThread);
      const unchanged = yield* service.get({ threadId });
      assert.strictEqual(unchanged.proposal!.concerns[0]!.state.type, "fixing");

      world.worktreeHead = "f1xed";
      yield* service.runEnded(fixThread);
      const fixed = yield* service.get({ threadId });
      assert.deepStrictEqual(fixed.proposal!.concerns[0]!.state, {
        type: "fixed",
        commit: "f1xed",
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "close settles the review and removes the worktree only when no fix thread is open",
    () => {
      const { world, layer } = makeWorld();
      return Effect.gen(function* () {
        const { service, threadId, proposal } = yield* startAndPropose([concern()]);
        yield* service.fix({
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          concernIds: ids(proposal),
        });
        const fixThread = world.launches[1]!.threadId;

        const closed = yield* service.close({ proposalId: proposal.id });
        assert.strictEqual(closed.state, "closed");
        assert.deepStrictEqual(world.settled, [threadId]);
        assert.deepStrictEqual(world.removed, []);

        world.openThreads.delete(fixThread);
        yield* service.close({ proposalId: proposal.id });
        assert.deepStrictEqual(world.removed, [worktreePath]);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("close keeps the worktree while a later review of the pull request uses it", () => {
    const { world, layer } = makeWorld();
    return Effect.gen(function* () {
      const { service, proposal } = yield* startAndPropose([concern()]);
      const later = yield* service.start({ projectId, repository: "acme/app", number: 12 });
      yield* service.close({ proposalId: proposal.id });
      assert.deepStrictEqual(world.removed, []);

      world.openThreads.delete(later.threadId);
      yield* service.close({ proposalId: proposal.id });
      assert.deepStrictEqual(world.removed, [worktreePath]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("close keeps a reused worktree that an unrelated open thread works in", () => {
    const { world, layer } = makeWorld();
    return Effect.gen(function* () {
      // The owner checked the pull request out in a worktree of its own before the review, and
      // the review's checkout reused it.
      world.openThreads.add("owner-checkout-thread");
      world.threadWorktrees.set("owner-checkout-thread", worktreePath);
      const { service, proposal } = yield* startAndPropose([concern()]);
      yield* service.close({ proposalId: proposal.id });
      assert.deepStrictEqual(world.removed, []);

      world.openThreads.delete("owner-checkout-thread");
      yield* service.close({ proposalId: proposal.id });
      assert.deepStrictEqual(world.removed, [worktreePath]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("close removes the worktree of a review that started no fix", () => {
    const { world, layer } = makeWorld();
    return Effect.gen(function* () {
      const { service, proposal } = yield* startAndPropose([concern()]);
      yield* service.close({ proposalId: proposal.id });
      assert.deepStrictEqual(world.removed, [worktreePath]);
    }).pipe(Effect.provide(layer));
  });
});
