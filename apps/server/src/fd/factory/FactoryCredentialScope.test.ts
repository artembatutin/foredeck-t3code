/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GitCommandError } from "@t3tools/contracts/git";
import { type FactoryDeliveryId, FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import {
  type WorkItemDetail,
  WorkItemId,
  type WorkItemRef,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { withGitFailureDiagnostics } from "../../vcs/GitVcsDriverCore.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { WorkService, workBranchName } from "../work-management/index.ts";
import * as FactoryChildren from "./FactoryChildren.ts";
import * as FactoryPlanning from "./FactoryPlanning.ts";
import * as FactoryPullRequest from "./FactoryPullRequest.ts";
import * as FactoryRecord from "./FactoryRecord.ts";
import * as FactoryReview from "./FactoryReview.ts";
import * as FactoryService from "./FactoryService.ts";
import * as FactorySettings from "./FactorySettings.ts";
import * as FactoryThreadEffects from "./FactoryThreadEffects.ts";
import * as FactoryWorkComments from "./FactoryWorkComments.ts";
import * as FactoryWorker from "./FactoryWorker.ts";
import * as FactoryBranchCleanup from "./FactoryBranchCleanup.ts";
import * as FactoryMainCheck from "./FactoryMainCheck.ts";
import * as Factory from "./index.ts";
import { FactoryForgeScopes, workflowScopeNote } from "./git/credentialScope.ts";
import { blockCode, needsYou, toFactoryDelivery } from "./snapshot.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import type { FactoryDeliveryState } from "./pipeline/state.ts";
import * as FactoryEvidence from "./verify/FactoryEvidence.ts";
import * as FactoryVerifyRunner from "./verify/FactoryVerifyRunner.ts";
import { requireRoleModel } from "./testkit/roleModel.ts";

const projectId = ProjectId.make("project-alpha");
const sourceId = WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");
const itemRef: WorkItemRef = { sourceId, itemId: WorkItemId.make("fd-aaaaaa") };
const item = {
  ref: itemRef,
  kind: "markdown",
  key: "fd-aaaaaa",
  title: "Add the export button",
} as unknown as WorkItemDetail;
const branch = workBranchName(item);
const author = ThreadId.make("thread-author");
const authorRun = RunId.make("run-author");
const reviewer = ThreadId.make("thread-reviewer");
const reviewRun = RunId.make("run-review");

/** The worktree the fake launches report, and its task baseline. */
interface World {
  worktree: { readonly cwd: string; readonly baseline: string } | null;
  /** Pushes the PR stage attempted, and whether GitHub refuses them for the `workflow` scope. */
  pushes: number;
  refuses: boolean;
  /** What the forge reports of the `workflow` scope; null when it cannot say. */
  scopeHeld: boolean | null;
  /** The note the author's launch reports, as FactoryThreadEffects takes it from the forge. */
  authorNote?: string;
}

// Git's diagnostic line for GitHub's refusal, as fd-ts0001 blocked on it.
const refusal = () =>
  withGitFailureDiagnostics(
    new GitCommandError({
      operation: "GitCore.push",
      command: "git push",
      cwd: "/repo",
      detail: "Git command failed.",
    }),
    {
      subcommand: "push",
      diagnostic:
        "! [remote rejected] feature -> feature (refusing to allow an OAuth App to create or update workflow `.github/workflows/ci.yml` without `workflow` scope)",
    },
  );

// Threads are faked: FactoryThreadEffects.test.ts and FactoryReview.test.ts cover their launches.
// Every run is still going when its launch returns; the test steps its end.
const fakes = (world: World) =>
  Layer.mergeAll(
    Layer.mock(WorkService.WorkService)({
      canonicalRef: (ref) => Effect.succeed(ref),
      resolveSource: () =>
        Effect.succeed({
          stored: { sourceId, projectId },
        } as unknown as WorkService.ResolvedSource),
      getItem: () => Effect.succeed(item),
    }),
    // No repository at the root: a start keeps the item's branch name (freshBranch.test.ts).
    Layer.mock(ProjectStore.ProjectStoreV2)({
      get: (id) =>
        Effect.succeedSome({
          projectId: id,
          workspaceRoot: "/nowhere",
        } as unknown as ProjectStore.ProjectRow),
    }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({ checkWorktreeBase: () => Effect.void }),
    Layer.mock(FactoryThreadEffects.FactoryThreadEffects)({
      requireRoleModel,
      launchThread: (_delivery, effect) =>
        Effect.sync(() => {
          const worktreePath = world.worktree?.cwd ?? "/nowhere";
          const baseline = world.worktree?.baseline ?? "b".repeat(40);
          return effect.role === "author"
            ? {
                threadId: author,
                runId: authorRun,
                worktreePath,
                baseline,
                ...(world.authorNote === undefined ? {} : { note: world.authorNote }),
              }
            : { threadId: reviewer, runId: reviewRun, worktreePath, baseline };
        }),
      runEnded: () => Effect.succeedNone,
      declineReviewerApprovals: () => Effect.void,
      threadState: () => Effect.succeed("present"),
    }),
    // Every review here arrives through the tool, never the fenced fallback.
    Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
    // FactoryPullRequest.test.ts opens pull requests; here an approved delivery's opens.
    Layer.mock(FactoryPullRequest.FactoryPullRequest)({
      open: () =>
        Effect.suspend(() => {
          world.pushes += 1;
          return world.refuses ? Effect.fail(refusal() as never) : Effect.void;
        }).pipe(
          Effect.as({
            pullRequest: {
              number: 7,
              url: "https://github.com/acme/alpha/pull/7",
              headBranch: branch,
            },
            threadId: author,
          }),
        ),
      // Follow-through rounds are FactoryFollowThrough.test.ts's; nothing here watches it.
      watch: () => Effect.succeedNone,
      // The refused push published nothing for a resume to recover.
      recover: () => Effect.succeed({ type: "none" }),
    }),
  );

/**
 * FactoryService, the worker, the verify runner, review judging and record as the server builds
 * them, on in-memory SQLite, real git, real processes and an evidence folder under a temp T3 home.
 */
const makeLayer = (world: World) =>
  FactoryService.layer.pipe(
    Layer.provideMerge(
      FactoryWorker.layer.pipe(
        Layer.provide(Layer.mock(FactoryMainCheck.FactoryMainCheck)({})),
        Layer.provide(Layer.mock(FactoryBranchCleanup.FactoryBranchCleanup)({})),
      ),
    ),
    // Transition comments are posted in FactoryWorkComments.test.ts; none is posted here.
    Layer.provide(Layer.mock(FactoryWorkComments.FactoryWorkComments)({ post: () => Effect.void })),
    Layer.provide(FactoryReview.layer),
    Layer.provide(Layer.mock(FactoryChildren.FactoryChildren)({})),
    Layer.provide(Layer.mock(FactoryPlanning.FactoryPlanning)({})),
    Layer.provide(FactoryRecord.layer),
    Layer.provide(FactoryVerifyRunner.layer.pipe(Layer.provide(ProcessRunner.layer))),
    Layer.provide(FactoryEvidence.layer),
    Layer.provide(fakes(world)),
    Layer.provideMerge(FactorySettings.layer),
    Layer.provideMerge(Factory.layerPersistence),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(
      Layer.succeed(FactoryForgeScopes, { holds: () => Effect.sync(() => world.scopeHeld) }),
    ),
    Layer.provideMerge(GitVcsDriver.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fd-factory-scope-" })),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );

const withWorld = <A, E, R>(body: (world: World) => Effect.Effect<A, E, R>) => {
  const world: World = { worktree: null, pushes: 0, refuses: true, scopeHeld: false };
  return body(world).pipe(Effect.provide(makeLayer(world)), Effect.scoped);
};

const ada = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];
const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({ operation: "test.git", cwd, args, timeoutMs: 10_000 });
    return result.stdout.trim();
  });
const writeFile = (cwd: string, name: string, text: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.makeDirectory(path.dirname(path.join(cwd, name)), { recursive: true });
    yield* fileSystem.writeFileString(path.join(cwd, name), text);
  });
const commit = (cwd: string, args: ReadonlyArray<string>) =>
  git(cwd, [...ada, "commit", "--no-verify", "--no-gpg-sign", ...args]);
/** The worktree's HEAD and its tree. */
const headOf = (cwd: string) =>
  Effect.map(git(cwd, ["rev-parse", "HEAD", "HEAD^{tree}"]), (out) => {
    const [headSha = "", tree = ""] = out.split("\n");
    return { headSha, tree };
  });

const decodeSettings = Schema.decodeUnknownSync(FactoryProjectSettings);
const useVerify = Effect.flatMap(FactorySettings.FactorySettings, (settings) =>
  settings.set(
    projectId,
    decodeSettings({
      verifyCommand: { executable: process.execPath, args: ["-e", 'console.log("checks pass")'] },
      // The test repository starts deliveries from its checkout, as before the branch settings.
      branches: { topLevelStart: "checkout" },
    }),
  ),
);

const start = Effect.flatMap(FactoryService.FactoryService, (service) =>
  service.start({ itemRef }),
);
const drain = Effect.flatMap(FactoryWorker.FactoryWorker, (worker) => worker.drain);
const runEnds = (deliveryId: FactoryDeliveryId, threadId: ThreadId, runId: RunId) =>
  Effect.flatMap(FactoryWorker.FactoryWorker, (worker) =>
    worker.step(deliveryId, { type: "run.finished", threadId, runId, status: "completed" }),
  ).pipe(Effect.andThen(drain));
const stateOf = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(FactoryDeliveryStore.FactoryDeliveryStore, (deliveries) =>
    deliveries.get(deliveryId),
  ).pipe(Effect.map((delivery): FactoryDeliveryState => Option.getOrThrow(delivery).state));

/** A review that passes: criterion 1 verified by the export's test. */
const passingReview = {
  verdict: "pass",
  findings: [],
  acceptance: [
    {
      criterion: 1,
      requirement: "The export writes CSV output.",
      status: "verified",
      evidence: "The export test covers CSV output.",
      paths: ["src/export.test.ts"],
    },
  ],
  missing_evidence: [],
};

/**
 * A repository standing in for the delivery worktree (the task baseline on `main`, the author's
 * commit on the delivery branch), and a started delivery whose author has finished, whose commit
 * passed verify, and whose reviewer submitted a passing review that is still awaiting its run's
 * end. Returns the delivery and the reviewed commit.
 */
const reviewAccepted = (world: World) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-scope-wt-" });
    yield* git(cwd, ["init", "-b", "main"]);
    yield* writeFile(cwd, "README.md", "root\n");
    yield* git(cwd, ["add", "-A"]);
    yield* commit(cwd, ["-m", "chore: root"]);
    const baseline = yield* git(cwd, ["rev-parse", "HEAD"]);
    yield* git(cwd, ["switch", "-c", branch]);
    yield* writeFile(cwd, "src/export.ts", "export const csv = 1;\n");
    yield* writeFile(cwd, "src/export.test.ts", "// covers csv\n");
    yield* git(cwd, ["add", "-A"]);
    yield* commit(cwd, ["-m", "feat: export the table as CSV"]);
    world.worktree = { cwd, baseline };

    yield* useVerify;
    const { deliveryId } = yield* start;
    yield* drain;
    yield* runEnds(deliveryId, author, authorRun);
    const verified = yield* stateOf(deliveryId);
    assert.strictEqual(verified.stage, "review");
    assert.deepStrictEqual(verified.awaiting, {
      type: "run",
      threadId: reviewer,
      runId: reviewRun,
    });

    const service = yield* FactoryService.FactoryService;
    yield* service.submitReview({ threadId: reviewer, review: passingReview });
    const reviewed = yield* headOf(cwd);
    const receipt = verified.receipts.at(-1);
    assert.deepStrictEqual({ headSha: receipt?.headSha, tree: receipt?.tree }, reviewed);
    return { cwd, deliveryId, reviewed };
  });

const resume = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(FactoryService.FactoryService, (service) => service.resume(deliveryId)).pipe(
    Effect.andThen(drain),
  );

/** An approved delivery whose PR stage's push GitHub refused for the `workflow` scope. */
const refusedPush = (world: World) =>
  Effect.gen(function* () {
    const { deliveryId } = yield* reviewAccepted(world);
    yield* runEnds(deliveryId, reviewer, reviewRun);
    return deliveryId;
  });

describe("a push refused for a missing token scope", () => {
  it.effect("blocks as credential_scope, naming the scope, the file and the command", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const deliveryId = yield* refusedPush(world);

        const state = yield* stateOf(deliveryId);
        assert.strictEqual(state.status, "blocked");
        assert.strictEqual(world.pushes, 1);
        assert.strictEqual(blockCode(state), "credential_scope");
        assert.deepInclude(state.block ?? {}, {
          credentialScope: {
            host: "github.com",
            scope: "workflow",
            file: ".github/workflows/ci.yml",
            command: "gh auth refresh -h github.com -s workflow",
          },
        });
        const reason = needsYou(state) ?? "";
        assert.include(reason, "`workflow` scope");
        assert.include(reason, ".github/workflows/ci.yml");
        assert.include(reason, "gh auth refresh -h github.com -s workflow");
      }),
    ),
  );

  it.effect("stays blocked on Resume, without pushing, while the scope is still missing", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const deliveryId = yield* refusedPush(world);
        const before = yield* stateOf(deliveryId);

        world.refuses = false;
        yield* resume(deliveryId);

        const after = yield* stateOf(deliveryId);
        assert.strictEqual(world.pushes, 1);
        assert.strictEqual(after.status, "blocked");
        assert.strictEqual(blockCode(after), "credential_scope");
        assert.strictEqual(needsYou(after), needsYou(before));
        assert.strictEqual(after.effectsIssued, before.effectsIssued);
      }),
    ),
  );

  it.effect.each([
    { name: "holds the scope", held: true },
    { name: "cannot say", held: null },
  ])("pushes again on Resume once the forge $name", ({ held }) =>
    withWorld((world) =>
      Effect.gen(function* () {
        const deliveryId = yield* refusedPush(world);

        world.refuses = false;
        world.scopeHeld = held;
        yield* resume(deliveryId);

        const state = yield* stateOf(deliveryId);
        assert.strictEqual(world.pushes, 2);
        assert.strictEqual(state.status, "pr_open");
        assert.isNull(state.block);
      }),
    ),
  );
});

describe("a delivery whose item names workflow files", () => {
  const note = workflowScopeNote();

  it.effect("carries the author launch's note without blocking, until its pull request opens", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        world.authorNote = note;
        world.refuses = false;
        const { deliveryId } = yield* reviewAccepted(world);
        const service = yield* FactoryService.FactoryService;
        const reviewing = Option.getOrThrow(yield* service.get(deliveryId));
        assert.strictEqual(reviewing.state.status, "running");
        assert.strictEqual(toFactoryDelivery(reviewing).note, note);
        assert.isUndefined(toFactoryDelivery(reviewing).blockReason);

        yield* runEnds(deliveryId, reviewer, reviewRun);
        const opened = Option.getOrThrow(yield* service.get(deliveryId));
        assert.strictEqual(opened.state.status, "pr_open");
        assert.isUndefined(toFactoryDelivery(opened).note);
      }),
    ),
  );
});
