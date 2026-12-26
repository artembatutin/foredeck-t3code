import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { FactoryCommand } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { type WorkActor, WorkService } from "../work-management/index.ts";
import type { GitVcsDriver } from "../../vcs/GitVcsDriver.ts";
import * as Factory from "./index.ts";
import {
  authorCommits,
  drainFactory,
  git,
  stateOf,
  withProject,
  type World,
} from "./testkit/deliveryHarness.ts";
import { awaitedRun, itemStatus, passingReview } from "./testkit/followThrough.ts";

/**
 * One item delivered across a project of several repositories on the server's real stack, with
 * core's task folders over real scratch repositories and the fake host: from the queue to done.
 */

const service = Factory.FactoryService.FactoryService;
const identity = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];

/** Fails until `file`, from the workspace's project folder, exists. */
const verifiesOnce = (file: string): FactoryCommand => ({
  executable: process.execPath,
  args: [
    "-e",
    `if (!require('node:fs').existsSync(${JSON.stringify(file)})) { console.log('missing ${file}'); process.exit(3); }`,
  ],
});

const saveMergeOrder = (projectId: ProjectId, repositoryMergeOrder: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const settings = yield* Factory.FactorySettings.FactorySettings;
    const current = yield* settings.get(projectId);
    yield* settings.set(projectId, { ...current, repositoryMergeOrder });
  }).pipe(Effect.orDie);

/**
 * A main check that appends a line to `runs` in `folder` each time it runs and fails: with code 1
 * when the workspace it runs in holds each of `repositories`, else 4. A failed check runs once
 * more, and no check that failed is skipped, so each check counts two runs.
 */
const countedMainCheck = (folder: string, repositories: ReadonlyArray<string>): FactoryCommand => ({
  executable: process.execPath,
  args: [
    "-e",
    `const fs = require("fs");
     fs.appendFileSync(${JSON.stringify(`${folder}/runs`)}, "run\\n");
     for (const name of ${JSON.stringify(repositories)}) {
       if (!fs.existsSync(name + "/README.md")) process.exit(4);
     }
     process.exit(1);`,
  ],
});

const saveMainCheck = (projectId: ProjectId, mainCheckCommand: FactoryCommand) =>
  Effect.gen(function* () {
    const settings = yield* Factory.FactorySettings.FactorySettings;
    const current = yield* settings.get(projectId);
    yield* settings.set(projectId, { ...current, mainCheckCommand });
  }).pipe(Effect.orDie);

/** How many times the main check of `countedMainCheck` ran. */
const mainCheckRuns = (folder: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const runs = `${folder}/runs`;
    if (!(yield* fileSystem.exists(runs))) return 0;
    return (yield* fileSystem.readFileString(runs)).split("\n").filter(Boolean).length;
  }).pipe(Effect.orDie);

/** Where the branch points in a repository and on its own origin; null where it is gone. */
const tips = (repository: string, branch: string) =>
  Effect.gen(function* () {
    const local = yield* git(repository, [
      "for-each-ref",
      "--format=%(objectname)",
      `refs/heads/${branch}`,
    ]);
    const remote = yield* git(repository, ["ls-remote", "origin", `refs/heads/${branch}`]);
    return { local: local || null, remote: remote.split("\t")[0] || null };
  });

interface Layout {
  /**
   * Each repository by its name in the workspace, with its folder in the owner's project and
   * where it sits from the project folder.
   */
  readonly repositories: ReadonlyArray<{
    readonly name: string;
    readonly folder: string;
    readonly at: string;
  }>;
  /** The two the author changes, the first merging last; `repair` fixes verify. */
  readonly changed: readonly [string, string];
  /** The file the repair commits, from the workspace's project folder. */
  readonly repair: string;
}

/**
 * Queues the item and starts it as a next start does, then: the author commits in both `changed`
 * repositories, verify fails once and the repair commits `repair` in the second, the reviewer
 * passes, and the project, which merges by itself, merges each pull request in its order.
 */
const deliverAcross = (world: World, layout: Layout) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const fileSystem = yield* FileSystem.FileSystem;
    const factory = yield* service;
    const [first, second] = layout.changed;
    const repositoryOf = (name: string) =>
      layout.repositories.find((repository) => repository.name === name) ??
      assert.fail(`No repository ${name}.`);
    const workspaceOf = (worktreePath: string, name: string) =>
      path.join(worktreePath, repositoryOf(name).at);
    const folderOf = (name: string) => repositoryOf(name).folder;
    yield* saveMergeOrder(world.projectId, [second, first]);

    // Queued and started by a next start, as an automatic start does.
    const next = yield* factory.startNext({ projectId: world.projectId });
    if (next.type !== "started") return assert.fail(`Nothing started: ${next.type}`);
    const author = yield* world.launched(next.delivery.deliveryId);
    const { deliveryId, worktreePath } = author;
    const started = yield* stateOf(deliveryId);
    assert.deepStrictEqual(
      started.repositories?.map(({ path: folder }) => folder),
      layout.repositories.map(({ folder }) => folder),
    );

    yield* authorCommits(
      workspaceOf(worktreePath, first),
      `feat: add the ${first || "app"} export`,
    );
    yield* authorCommits(
      workspaceOf(worktreePath, second),
      `feat: add the ${second || "app"} export`,
      "export const y = 1;\n",
    );
    yield* world.endRun(author.runId, "completed");

    // Verify, run once for the workspace, fails; the repair turn is the author's.
    const repair = yield* awaitedRun(deliveryId);
    const repairing = yield* stateOf(deliveryId);
    assert.strictEqual(repair.threadId, author.threadId);
    assert.strictEqual(repairing.stage, "repair");
    assert.strictEqual(repairing.rounds.fix, 1);
    assert.strictEqual(repairing.receipts.length, 1);
    assert.notStrictEqual(repairing.receipts[0]?.code, 0);
    const fixed = path.join(worktreePath, layout.repair);
    yield* fileSystem.writeFileString(fixed, "export const fixed = 1;\n");
    yield* git(path.dirname(fixed), ["add", "-A"]);
    yield* git(path.dirname(fixed), [
      ...identity,
      "commit",
      "--no-verify",
      "-m",
      "fix: add what verify checks",
    ]);
    yield* world.endRun(repair.runId, "completed");

    // Verify passes; one review judges the whole workspace and passes it.
    const reviewer = yield* awaitedRun(deliveryId);
    const reviewing = yield* stateOf(deliveryId);
    assert.strictEqual(reviewing.stage, "review");
    assert.strictEqual(reviewing.receipts.at(-1)?.code, 0);
    const verified = reviewing.receipts.at(-1)?.repositories ?? assert.fail("No receipt.");
    yield* factory.submitReview({
      threadId: reviewer.threadId,
      review: {
        ...passingReview(),
        acceptance: passingReview().acceptance.map((criterion) => ({
          ...criterion,
          paths: [first === "" ? "export.ts" : `${first}/export.ts`],
        })),
      },
    });
    yield* world.endRun(reviewer.runId, "completed");
    yield* drainFactory;

    const done = yield* stateOf(deliveryId);
    const headOf = (name: string) =>
      verified.find((repository) => repository.path === name)?.headSha ??
      assert.fail(`No verified head in ${name || "the project folder"}.`);
    return { deliveryId, worktreePath, branch: done.branch, done, headOf, folderOf };
  });

/** Asserts the delivery opened, linked and merged one pull request in each changed repository. */
const assertDeliveredAcross = (
  world: World,
  layout: Layout,
  delivered: Effect.Success<ReturnType<typeof deliverAcross>>,
) =>
  Effect.gen(function* () {
    const { done, headOf, folderOf, branch } = delivered;
    const [first, second] = layout.changed;
    assert.strictEqual(done.status, "done");

    // One pull request in each changed repository and none in the other.
    const opened = (done.repositories ?? []).flatMap(({ name, pullRequest }) =>
      pullRequest === undefined ? [] : [{ name, pullRequest }],
    );
    assert.deepStrictEqual(opened.map(({ name }) => name).toSorted(), [first, second].toSorted());
    assert.deepStrictEqual(
      opened.map(({ pullRequest }) => pullRequest.outcome),
      ["merged", "merged"],
    );
    assert.lengthOf(
      world.pullRequestCalls.filter(({ input }) => input.action === "create_pr"),
      2,
    );
    const pullRequestOf = (name: string) =>
      opened.find((each) => each.name === name)?.pullRequest ?? assert.fail(`None in ${name}.`);
    // Each links the other.
    assert.include(
      world.hostedPullRequestBody(pullRequestOf(first).number),
      pullRequestOf(second).url,
    );
    assert.include(
      world.hostedPullRequestBody(pullRequestOf(second).number),
      pullRequestOf(first).url,
    );

    // Merged in the project's order, each at its verified commit.
    assert.deepStrictEqual(world.hostedMerges, [
      { number: pullRequestOf(second).number, expectedHeadSha: headOf(second) },
      { number: pullRequestOf(first).number, expectedHeadSha: headOf(first) },
    ]);
    assert.strictEqual(yield* itemStatus(world.itemRef), "done");

    // The workspace and both branches, here and on each origin, are gone.
    assert.isFalse(yield* world.exists(delivered.worktreePath));
    for (const name of [first, second]) {
      assert.deepStrictEqual(yield* tips(folderOf(name), branch), { local: null, remote: null });
    }
  });

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
};

/** Puts the world's item under a new parent and returns the parent's branch name. */
const underParent = (world: World) =>
  Effect.gen(function* () {
    const work = yield* WorkService.WorkService;
    const parent = yield* work.createItem(owner, {
      sourceId: world.itemRef.sourceId,
      title: "Ship the export",
    });
    yield* work.updateItem(owner, { ref: world.itemRef, parent: parent.ref.itemId });
    // Worked on through its children, so no start takes it.
    yield* work.setStatus(owner, { ref: parent.ref, status: "in_progress" });
    return `release/${parent.key}`;
  }).pipe(Effect.orDie);

/** The three-repository layout, `api` and `web` changed. */
const threeRepositories = (world: World) =>
  Effect.map(Path.Path, (path): Layout => ({
    repositories: ["api", "docs", "web"].map((name) => ({
      name,
      folder: path.join(world.root, name),
      at: name,
    })),
    changed: ["api", "web"],
    repair: "web/fixed.ts",
  }));

describe("Factory delivers an item under a parent across a project of several repositories", () => {
  it.live(
    "makes the parent's branch only in the repositories it changed and targets it in each",
    () =>
      withProject(
        verifiesOnce("web/fixed.ts"),
        (world) =>
          Effect.gen(function* () {
            const path = yield* Path.Path;
            const parentBranch = yield* underParent(world);
            const layout = yield* threeRepositories(world);
            const folder = (name: string) => path.join(world.root, name);
            // What each changed repository's branch records as its pull request's base, read as
            // the first pull request opens.
            const targets: Record<string, string> = {};
            const services = yield* Effect.context<FileSystem.FileSystem | GitVcsDriver>();
            world.publishHooks.push(
              Effect.gen(function* () {
                const [call] = world.pullRequestCalls;
                for (const name of ["api", "web"]) {
                  targets[name] = yield* git(folder(name), [
                    "config",
                    "--get",
                    `branch.${call?.branch}.t3-merge-base-ref`,
                  ]);
                }
              }).pipe(Effect.orDie, Effect.provideContext(services)),
            );

            const delivered = yield* deliverAcross(world, layout);
            yield* assertDeliveredAcross(world, layout, delivered);
            const tracking = `refs/remotes/origin/${parentBranch}`;
            assert.deepStrictEqual(targets, { api: tracking, web: tracking });
            // Each started from its own base (the project starts from its checkouts), the branch not
            // existing yet; those changed moved onto it.
            assert.deepStrictEqual(
              delivered.done.repositories?.map(({ name, baseRef }) => ({ name, baseRef })),
              [
                { name: "api", baseRef: tracking },
                { name: "docs", baseRef: "HEAD" },
                { name: "web", baseRef: tracking },
              ],
            );
            // Made from main and pushed where the work was published, and nowhere else.
            for (const name of ["api", "web"]) {
              const main = yield* git(folder(name), ["rev-parse", "main"]);
              assert.strictEqual((yield* tips(folder(name), parentBranch)).remote, main);
            }
            assert.isNull((yield* tips(folder("docs"), parentBranch)).remote);
          }),
        { merge: "automatic", repositories: { names: ["api", "docs", "web"] } },
      ),
  );

  it.live("blocks naming the repository whose parent branch cannot be pushed", () =>
    withProject(
      verifiesOnce("web/fixed.ts"),
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const fileSystem = yield* FileSystem.FileSystem;
          const parentBranch = yield* underParent(world);
          const layout = yield* threeRepositories(world);
          // web's remote refuses the parent's branch.
          const hook = path.join(path.dirname(world.root), "web.git", "hooks", "pre-receive");
          yield* fileSystem.writeFileString(
            hook,
            `#!/bin/sh\nif grep -q 'refs/heads/${parentBranch}$'; then echo refused >&2; exit 1; fi\n`,
          );
          yield* fileSystem.chmod(hook, 0o755);

          const delivered = yield* deliverAcross(world, layout);
          const { done } = delivered;
          assert.strictEqual(done.status, "blocked");
          const detail = done.block?.reason === "effect_failed" ? done.block.detail : "";
          assert.include(detail, "in repository web");
          assert.include(detail, parentBranch);
          assert.include(detail, "never falls back to the default branch");
          // Nothing was opened, and web's branch records no base it would fall back to.
          assert.lengthOf(
            world.pullRequestCalls.filter(({ input }) => input.action === "create_pr"),
            0,
          );
          assert.isNull((yield* tips(path.join(world.root, "web"), parentBranch)).remote);
        }),
      { merge: "automatic", repositories: { names: ["api", "docs", "web"] } },
    ),
  );
});

describe("Factory delivers an item across a project of several repositories", () => {
  it.live("from the queue to done in a plain folder of three, two of them changed", () =>
    withProject(
      verifiesOnce("web/fixed.ts"),
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const fileSystem = yield* FileSystem.FileSystem;
          const runs = path.join(path.dirname(world.root), "main-check-runs");
          yield* fileSystem.makeDirectory(runs);
          yield* saveMainCheck(world.projectId, countedMainCheck(runs, ["api", "docs", "web"]));
          const layout: Layout = {
            repositories: ["api", "docs", "web"].map((name) => ({
              name,
              folder: path.join(world.root, name),
              at: name,
            })),
            changed: ["api", "web"],
            repair: "web/fixed.ts",
          };
          const delivered = yield* deliverAcross(world, layout);
          yield* assertDeliveredAcross(world, layout, delivered);
          // The unchanged repository has no branch of the delivery, and nothing published there.
          assert.deepStrictEqual(yield* tips(path.join(world.root, "docs"), delivered.branch), {
            local: null,
            remote: null,
          });
          assert.notInclude(
            world.pullRequestCalls.map(({ input }) => input.cwd),
            path.join(delivered.worktreePath, "docs"),
          );

          // Its two pull requests merged, main is checked once (run once more as it failed),
          // across all three repositories.
          assert.strictEqual(yield* mainCheckRuns(runs), 2);
          const settings = yield* Factory.FactorySettings.FactorySettings;
          const checked = yield* settings.mainCheck(world.projectId);
          if (checked._tag === "None") return assert.fail("No main check recorded.");
          assert.deepInclude(checked.value, { passed: false, code: 1 });
          const originMain = (name: string) =>
            git(path.join(world.root, name), ["rev-parse", "refs/remotes/origin/main"]);
          assert.deepStrictEqual(checked.value.repositories, [
            { name: "api", commit: yield* originMain("api") },
            { name: "docs", commit: yield* originMain("docs") },
            { name: "web", commit: yield* originMain("web") },
          ]);
        }),
      { merge: "automatic", repositories: { names: ["api", "docs", "web"] } },
    ),
  );

  it.live(
    "from the queue to done when the project folder is a repository that tracks one more",
    () =>
      withProject(
        verifiesOnce("../shared/fixed.ts"),
        (world) =>
          Effect.gen(function* () {
            const path = yield* Path.Path;
            const layout: Layout = {
              repositories: [
                { name: "", folder: world.root, at: "." },
                {
                  name: "shared",
                  folder: path.join(path.dirname(world.root), "shared"),
                  at: "../shared",
                },
              ],
              changed: ["", "shared"],
              repair: "../shared/fixed.ts",
            };
            const delivered = yield* deliverAcross(world, layout);
            yield* assertDeliveredAcross(world, layout, delivered);
          }),
        { merge: "automatic", repositories: { names: [], root: true, beside: ["shared"] } },
      ),
  );
});
