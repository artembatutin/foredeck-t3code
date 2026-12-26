/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import {
  type WorkCommentResult,
  type WorkItemCreateInput,
  type WorkItemDetail,
  WorkItemId,
  type WorkItemSummary,
  type WorkSource,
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
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { WorkService } from "../work-management/index.ts";
import * as FactoryMainCheck from "./FactoryMainCheck.ts";
import {
  alreadyPassed,
  LAST_PASSED_ENV,
  runsAgain,
  workspaceIdentity,
} from "./FactoryMainCheck.ts";
import * as FactorySettings from "./FactorySettings.ts";
import * as Factory from "./index.ts";
import { realTaskFolders } from "./testkit/deliveryHarness.ts";
import * as FactoryEvidence from "./verify/FactoryEvidence.ts";
import * as FactoryVerifyRunner from "./verify/FactoryVerifyRunner.ts";

const projectId = ProjectId.make("project-main-check");
const decodeSettings = Schema.decodeUnknownSync(FactoryProjectSettings);

/** A command that runs `script` with the current Node executable. */
const node = (script: string) => ({ executable: process.execPath, args: ["-e", script] });

const fixSource = WorkSourceId.make("6f1c2e3a-0b1d-4c5e-8f9a-0123456789ab");

/** What the fake Work saw: the items created, each item's status and the comments posted. */
interface FakeWork {
  /** Whether the project's one source creates items. */
  creates: boolean;
  /** Whether a comment write fails. */
  failComments: boolean;
  readonly created: Array<WorkItemCreateInput>;
  readonly statuses: Map<string, string>;
  readonly comments: Array<{ readonly itemId: string; readonly body: string }>;
}

const fakeWork = (): FakeWork => ({
  creates: true,
  failComments: false,
  created: [],
  statuses: new Map(),
  comments: [],
});

/** Work with one source of the project, holding its items in `state`. */
const workLayer = (state: FakeWork) =>
  Layer.mock(WorkService.WorkService)({
    listSources: () =>
      Effect.sync(() => ({
        sources: [
          {
            sourceId: fixSource,
            capabilities: {
              create: state.creates,
              statuses: ["todo", "in_progress", "done", "cancelled"],
            },
          } as unknown as WorkSource,
        ],
      })),
    createItem: (_actor, input) =>
      Effect.sync(() => {
        state.created.push(input);
        const itemId = WorkItemId.make(`fix-${state.created.length}`);
        state.statuses.set(itemId, "todo");
        return { ref: { sourceId: input.sourceId, itemId } } as WorkItemSummary;
      }),
    getItem: (_actor, { ref }) =>
      Effect.sync(() => ({ ref, status: state.statuses.get(ref.itemId) }) as WorkItemDetail),
    setStatus: (_actor, { ref, status }) =>
      Effect.sync(() => {
        if (status !== undefined) state.statuses.set(ref.itemId, status);
        return { ref } as WorkItemSummary;
      }),
    addComment: (_actor, { ref, body }) =>
      state.failComments
        ? Effect.die(new Error("comments are down"))
        : Effect.sync(() => {
            state.comments.push({ itemId: ref.itemId, body });
            return {} as WorkCommentResult;
          }),
  });

/**
 * The main check over real git and processes, for a project rooted at `workspaceRoot`, with core's
 * task folders, which find the repositories a plain project folder holds.
 */
const layerFor = (
  workspaceRoot: string,
  runner: Layer.Layer<FactoryVerifyRunner.FactoryVerifyRunner, never, never> | null = null,
  work: FakeWork = fakeWork(),
) =>
  FactoryMainCheck.layer.pipe(
    Layer.provide(workLayer(work)),
    Layer.provide(
      runner ??
        FactoryVerifyRunner.layer.pipe(
          Layer.provide(FactoryEvidence.layer),
          Layer.provide(ProcessRunner.layer),
        ),
    ),
    Layer.provide(
      realTaskFolders.pipe(
        Layer.provide(ProjectionStore.layer),
        Layer.provide(ServerSettings.layerTest()),
      ),
    ),
    Layer.provide(
      Layer.unwrap(
        Effect.sync(() => {
          const row = {
            projectId,
            workspaceRoot,
            trackedFolders: [],
          } as unknown as ProjectStore.ProjectRow;
          return Layer.mock(ProjectStore.ProjectStoreV2)({
            get: (id) => Effect.succeed(id === projectId ? Option.some(row) : Option.none()),
            list: () => Effect.succeed([row]),
            findActiveByWorkspaceRoot: () => Effect.succeedNone,
          });
        }),
      ),
    ),
    Layer.provideMerge(FactorySettings.layer),
    Layer.provideMerge(Factory.layerPersistence),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(GitVcsDriver.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fd-factory-main-" })),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(PlatformNodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );

/** Git for building the fixture repositories, apart from the layer under test. */
const gitLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fd-factory-main-git-" })),
  Layer.provideMerge(PlatformNodeCrypto.layer),
  Layer.provideMerge(NodeServices.layer),
);

const gitIn = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({ operation: "test.git", cwd, args, timeoutMs: 10_000 });
    return result.stdout.trim();
  });

const ada = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];
const commitArgs = [...ada, "commit", "--no-verify", "--no-gpg-sign", "-m"];

/**
 * A checkout tracking `origin/main`, one commit behind it: another clone pushed `NEW.md` after
 * the checkout last fetched. Returns the checkout and both commits.
 */
const checkoutBehindOrigin = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-repo-" });
  const origin = path.join(base, "origin.git");
  const root = path.join(base, "checkout");
  const other = path.join(base, "other");
  yield* gitIn(base, ["init", "--bare", "-b", "main", origin]);
  yield* gitIn(base, ["init", "-b", "main", root]);
  yield* fileSystem.writeFileString(path.join(root, "README.md"), "root\n");
  yield* gitIn(root, ["add", "README.md"]);
  yield* gitIn(root, [...commitArgs, "chore: root"]);
  yield* gitIn(root, ["remote", "add", "origin", origin]);
  yield* gitIn(root, ["push", "-u", "origin", "main"]);
  const head = yield* gitIn(root, ["rev-parse", "HEAD"]);
  yield* gitIn(base, ["clone", origin, other]);
  yield* fileSystem.writeFileString(path.join(other, "NEW.md"), "merged\n");
  yield* gitIn(other, ["add", "NEW.md"]);
  yield* gitIn(other, [...commitArgs, "feat: merged"]);
  yield* gitIn(other, ["push", "origin", "main"]);
  const merged = yield* gitIn(other, ["rev-parse", "HEAD"]);
  return { root, head, merged, other };
});

/** Pushes another commit to `origin/main` from the other clone, returning it. */
const pushAnother = (other: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.writeFileString(path.join(other, "LATER.md"), "later\n");
    yield* gitIn(other, ["add", "LATER.md"]);
    yield* gitIn(other, [...commitArgs, "feat: later"]);
    yield* gitIn(other, ["push", "origin", "main"]);
    return yield* gitIn(other, ["rev-parse", "HEAD"]);
  });

const setMainCheck = (settings: Partial<Record<string, unknown>>) =>
  Effect.flatMap(FactorySettings.FactorySettings, (service) =>
    service.set(projectId, decodeSettings({ verifyCommand: node("process.exit(0)"), ...settings })),
  );

const run = Effect.flatMap(FactoryMainCheck.FactoryMainCheck, (check) => check.run(projectId));

/** The check the worker queues after a merge. */
const queued = Effect.flatMap(FactoryMainCheck.FactoryMainCheck, (check) =>
  check.run(projectId, { skipPassed: true }),
);

const recorded = Effect.flatMap(FactorySettings.FactorySettings, (service) =>
  service.mainCheck(projectId),
);

const worktrees = (root: string) =>
  gitIn(root, ["worktree", "list", "--porcelain"]).pipe(
    Effect.map((list) => list.split("\n").filter((line) => line.startsWith("worktree "))),
  );

const readLog = (logPath: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) => fileSystem.readFileString(logPath));

/**
 * A main check command that appends a line to `runs` in a folder outside the worktree each time it
 * runs, then exits with `exitOn(runCount)`, written as a JavaScript expression of `n`.
 */
const countingCheck = (folder: string, exitOn: string) =>
  node(
    `const fs = require("fs");
     const file = ${JSON.stringify(folder)} + "/runs";
     fs.appendFileSync(file, "run\\n");
     const n = fs.readFileSync(file, "utf8").split("\\n").filter(Boolean).length;
     console.log("main check run " + n);
     process.exit(${exitOn});`,
  );

const runCount = (folder: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
    fileSystem.readFileString(`${folder}/runs`),
  ).pipe(Effect.map((text) => text.split("\n").filter(Boolean).length));

const logsIn = (logPath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const names = yield* fileSystem.readDirectory(path.dirname(logPath));
    return names.filter((name) => name.endsWith(".log")).toSorted();
  });

describe("runsAgain", () => {
  it("runs again after a nonzero exit or a signal, not after a pass or a timeout", () => {
    assert.isTrue(runsAgain({ code: 1, timedOut: false }));
    assert.isTrue(runsAgain({ code: null, timedOut: false }));
    assert.isFalse(runsAgain({ code: null, timedOut: true }));
    assert.isFalse(runsAgain({ code: 0, timedOut: false }));
  });
});

describe("alreadyPassed", () => {
  const stored = (passed: boolean, timedOut = false) =>
    Option.some({
      commit: "tip",
      passed,
      code: passed ? 0 : timedOut ? null : 1,
      timedOut,
      finishedAt: "2026-12-05T10:00:00.000Z",
      logPath: "/logs/main-check-1.log",
    });

  it("skips only a commit whose last recorded check passed", () => {
    assert.isFalse(alreadyPassed(Option.none(), "tip"));
    assert.isTrue(alreadyPassed(stored(true), "tip"));
    assert.isFalse(alreadyPassed(stored(true), "other"));
    assert.isFalse(alreadyPassed(stored(false), "tip"));
    assert.isFalse(alreadyPassed(stored(false, true), "tip"));
  });
});

describe("FactoryMainCheck.run", () => {
  it.live("checks the fetched tip of the tracked branch in a worktree it removes", () =>
    Effect.gen(function* () {
      const { root, head, merged } = yield* checkoutBehindOrigin;
      yield* Effect.gen(function* () {
        // The setup command prepares the worktree first, as it does a delivery's.
        yield* setMainCheck({
          setupCommand: node(`require("fs").writeFileSync("SETUP", "")`),
          mainCheckCommand: node(
            `const fs = require("fs");
             if (!fs.existsSync("NEW.md") || !fs.existsSync("SETUP")) process.exit(3);
             console.log("main is green");`,
          ),
        });
        const result = Option.getOrThrow(yield* run);
        assert.deepInclude(result, { commit: merged, passed: true, code: 0, timedOut: false });
        assert.include(yield* readLog(result.logPath), "main is green");
        assert.deepStrictEqual(yield* recorded, Option.some(result));
        // Only the checkout is left, still at the commit it had.
        assert.lengthOf(yield* worktrees(root), 1);
        assert.strictEqual(yield* gitIn(root, ["rev-parse", "HEAD"]), head);
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live.each([
    {
      lockfiles: ["package-lock.json"],
      saved: null,
      setup: [{ executable: "npm", args: ["ci"] }],
    },
    { lockfiles: ["package-lock.json", "pnpm-lock.yaml"], saved: null, setup: [] },
    {
      lockfiles: ["package-lock.json"],
      saved: { executable: "make", args: ["deps"] },
      setup: [{ executable: "make", args: ["deps"] }],
    },
  ])(
    "with $lockfiles and $saved saved, runs $setup before the check",
    ({ lockfiles, saved, setup }) =>
      Effect.gen(function* () {
        const { root, other } = yield* checkoutBehindOrigin;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        for (const lockfile of lockfiles) {
          yield* fileSystem.writeFileString(path.join(other, lockfile), "{}\n");
        }
        yield* gitIn(other, ["add", "-A"]);
        yield* gitIn(other, [...commitArgs, "chore: lockfiles"]);
        yield* gitIn(other, ["push", "origin", "main"]);
        const asked: Array<ReadonlyArray<unknown>> = [];
        const runner = Layer.mock(FactoryVerifyRunner.FactoryVerifyRunner)({
          mainCheck: (input) =>
            Effect.sync(() => {
              asked.push(input.commands);
              return { code: 0, timedOut: false, logPath: path.join(root, "main-check.log") };
            }),
        });
        const check = node("process.exit(0)");
        yield* Effect.gen(function* () {
          yield* setMainCheck({ setupCommand: saved, mainCheckCommand: check });
          yield* run;
        }).pipe(Effect.provide(layerFor(root, runner)));
        assert.deepStrictEqual(asked, [[...setup, check]]);
      }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("records a failing check with its exit code and output", () =>
    Effect.gen(function* () {
      const { root, merged } = yield* checkoutBehindOrigin;
      yield* Effect.gen(function* () {
        yield* setMainCheck({
          mainCheckCommand: node(`console.error("2 tests failed"); process.exit(1);`),
        });
        const result = Option.getOrThrow(yield* run);
        assert.deepInclude(result, { commit: merged, passed: false, code: 1, timedOut: false });
        assert.include(yield* readLog(result.logPath), "2 tests failed");
        assert.deepStrictEqual(yield* recorded, Option.some(result));
        assert.lengthOf(yield* worktrees(root), 1);
        // It failed twice: the second run's log is the one recorded, after the first's.
        assert.match(result.logPath, /main-check-2\.log$/);

        // A later run that passes replaces it, in a log of its own.
        yield* setMainCheck({ mainCheckCommand: node(`console.log("fixed")`) });
        const next = Option.getOrThrow(yield* run);
        assert.isTrue(next.passed);
        assert.notStrictEqual(next.logPath, result.logPath);
        assert.deepStrictEqual(yield* recorded, Option.some(next));
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live(
    "runs and records nothing for a project with neither a main check nor a verify command",
    () =>
      Effect.gen(function* () {
        const { root } = yield* checkoutBehindOrigin;
        yield* Effect.gen(function* () {
          yield* setMainCheck({ verifyCommand: null });
          assert.isTrue(Option.isNone(yield* run));
          assert.isTrue(Option.isNone(yield* recorded));
          const { stateDir } = yield* ServerConfig.ServerConfig;
          const path = yield* Path.Path;
          const fileSystem = yield* FileSystem.FileSystem;
          assert.isFalse(yield* fileSystem.exists(path.join(stateDir, "fd-factory", "main-check")));
          assert.lengthOf(yield* worktrees(root), 1);
        }).pipe(Effect.provide(layerFor(root)));
      }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("runs the verify command when no main check command is saved", () =>
    Effect.gen(function* () {
      const { root, merged } = yield* checkoutBehindOrigin;
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-runs-" });
      yield* Effect.gen(function* () {
        yield* setMainCheck({ verifyCommand: countingCheck(folder, "0") });
        const result = Option.getOrThrow(yield* run);
        assert.deepInclude(result, { commit: merged, passed: true, code: 0 });
        assert.strictEqual(yield* runCount(folder), 1);
        assert.include(yield* readLog(result.logPath), "main check run 1");
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("runs a saved main check command instead of the verify command", () =>
    Effect.gen(function* () {
      const { root } = yield* checkoutBehindOrigin;
      const fileSystem = yield* FileSystem.FileSystem;
      const verified = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-verify-" });
      const checked = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "fd-factory-main-runs-",
      });
      yield* Effect.gen(function* () {
        yield* setMainCheck({
          verifyCommand: countingCheck(verified, "0"),
          mainCheckCommand: countingCheck(checked, "0"),
        });
        assert.isTrue(Option.getOrThrow(yield* run).passed);
        assert.strictEqual(yield* runCount(checked), 1);
        assert.isFalse(yield* fileSystem.exists(`${verified}/runs`));
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("runs a failing check once more and records the second run when it passes", () =>
    Effect.gen(function* () {
      const { root, merged } = yield* checkoutBehindOrigin;
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-runs-" });
      yield* Effect.gen(function* () {
        yield* setMainCheck({ mainCheckCommand: countingCheck(folder, "n === 1 ? 1 : 0") });
        const result = Option.getOrThrow(yield* run);
        assert.deepInclude(result, { commit: merged, passed: true, code: 0, timedOut: false });
        assert.deepStrictEqual(yield* recorded, Option.some(result));
        assert.strictEqual(yield* runCount(folder), 2);
        assert.include(yield* readLog(result.logPath), "main check run 2");
        assert.deepStrictEqual(yield* logsIn(result.logPath), [
          "main-check-1.log",
          "main-check-2.log",
        ]);
        assert.lengthOf(yield* worktrees(root), 1);
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("records the second run of a check that fails twice, and runs it no more", () =>
    Effect.gen(function* () {
      const { root, merged } = yield* checkoutBehindOrigin;
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-runs-" });
      yield* Effect.gen(function* () {
        yield* setMainCheck({ mainCheckCommand: countingCheck(folder, "n + 1") });
        const result = Option.getOrThrow(yield* run);
        assert.deepInclude(result, { commit: merged, passed: false, code: 3, timedOut: false });
        assert.deepStrictEqual(yield* recorded, Option.some(result));
        assert.strictEqual(yield* runCount(folder), 2);
        assert.match(result.logPath, /main-check-2\.log$/);
        assert.include(yield* readLog(result.logPath), "main check run 2");
        assert.lengthOf(yield* worktrees(root), 1);
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("runs a passing check once", () =>
    Effect.gen(function* () {
      const { root } = yield* checkoutBehindOrigin;
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-runs-" });
      yield* Effect.gen(function* () {
        yield* setMainCheck({ mainCheckCommand: countingCheck(folder, "0") });
        const result = Option.getOrThrow(yield* run);
        assert.isTrue(result.passed);
        assert.strictEqual(yield* runCount(folder), 1);
        assert.deepStrictEqual(yield* logsIn(result.logPath), ["main-check-1.log"]);
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("runs nothing for a queued check on a commit that already passed", () =>
    Effect.gen(function* () {
      const { root } = yield* checkoutBehindOrigin;
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-runs-" });
      yield* Effect.gen(function* () {
        yield* setMainCheck({ mainCheckCommand: countingCheck(folder, "0") });
        const first = Option.getOrThrow(yield* run);
        assert.isTrue(first.passed);

        assert.deepStrictEqual(yield* queued, Option.some(first));
        assert.strictEqual(yield* runCount(folder), 1);
        assert.deepStrictEqual(yield* recorded, Option.some(first));
        assert.deepStrictEqual(yield* logsIn(first.logPath), ["main-check-1.log"]);
        assert.lengthOf(yield* worktrees(root), 1);
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("runs a queued check once a new commit lands on the tracked branch", () =>
    Effect.gen(function* () {
      const { root, merged, other } = yield* checkoutBehindOrigin;
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-runs-" });
      yield* Effect.gen(function* () {
        yield* setMainCheck({ mainCheckCommand: countingCheck(folder, "0") });
        assert.strictEqual(Option.getOrThrow(yield* run).commit, merged);
        const later = yield* pushAnother(other);

        const next = Option.getOrThrow(yield* queued);
        assert.strictEqual(yield* runCount(folder), 2);
        assert.strictEqual(next.commit, later);
        assert.deepStrictEqual(yield* recorded, Option.some(next));
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("runs a queued check again on a commit whose check failed", () =>
    Effect.gen(function* () {
      const { root, merged } = yield* checkoutBehindOrigin;
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-runs-" });
      yield* Effect.gen(function* () {
        yield* setMainCheck({ mainCheckCommand: countingCheck(folder, "n + 1") });
        const failed = Option.getOrThrow(yield* run);
        assert.isFalse(failed.passed);
        assert.strictEqual(yield* runCount(folder), 2);

        const again = Option.getOrThrow(yield* queued);
        assert.strictEqual(yield* runCount(folder), 4);
        assert.deepInclude(again, { commit: merged, passed: false, code: 5 });
        assert.deepStrictEqual(yield* recorded, Option.some(again));
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("Check main now runs again on a commit that already passed", () =>
    Effect.gen(function* () {
      const { root } = yield* checkoutBehindOrigin;
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-runs-" });
      yield* Effect.gen(function* () {
        yield* setMainCheck({ mainCheckCommand: countingCheck(folder, "0") });
        const first = Option.getOrThrow(yield* run);
        const again = Option.getOrThrow(yield* run);
        assert.strictEqual(yield* runCount(folder), 2);
        assert.strictEqual(again.commit, first.commit);
        assert.deepStrictEqual(yield* recorded, Option.some(again));
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("gives each check the last commit a check passed on, kept through a failure", () =>
    Effect.gen(function* () {
      const { root, merged, other } = yield* checkoutBehindOrigin;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-env-" });
      const failFlag = path.join(folder, "fail");
      yield* Effect.gen(function* () {
        // Prints what it was given, and fails while the flag file exists.
        yield* setMainCheck({
          mainCheckCommand: node(
            `console.log("last passed [" + process.env.${LAST_PASSED_ENV} + "]");
             if (require("fs").existsSync(${JSON.stringify(failFlag)})) process.exit(1);`,
          ),
        });
        const given = (result: { readonly logPath: string }) =>
          readLog(result.logPath).pipe(Effect.map((log) => log.match(/last passed \[(.*)\]/)?.[1]));

        // No check passed yet: an empty variable.
        const first = Option.getOrThrow(yield* run);
        assert.deepInclude(first, { commit: merged, passed: true, lastPassedCommit: merged });
        assert.strictEqual(yield* given(first), "");

        const later = yield* pushAnother(other);
        yield* fileSystem.writeFileString(failFlag, "");
        const failed = Option.getOrThrow(yield* run);
        assert.deepInclude(failed, { commit: later, passed: false, lastPassedCommit: merged });
        assert.strictEqual(yield* given(failed), merged);

        // After the failure, still the commit that last passed.
        yield* fileSystem.remove(failFlag);
        const fixed = Option.getOrThrow(yield* run);
        assert.deepInclude(fixed, { commit: later, passed: true, lastPassedCommit: later });
        assert.strictEqual(yield* given(fixed), merged);

        // Run again on the commit that passed: never that commit itself.
        const again = Option.getOrThrow(yield* run);
        assert.strictEqual(yield* given(again), "");
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("writes one fix item for a failing commit, and none when it fails there again", () =>
    Effect.gen(function* () {
      const { root, merged } = yield* checkoutBehindOrigin;
      const work = fakeWork();
      yield* Effect.gen(function* () {
        yield* setMainCheck({
          mainCheckCommand: node(
            `console.error("FAIL src/sum.test.ts token=abcdef123456"); process.exit(1);`,
          ),
          pipeline: { start: "automatic" },
        });
        const failed = Option.getOrThrow(yield* run);
        assert.isFalse(failed.passed);
        assert.lengthOf(work.created, 1);
        const [input] = work.created;
        assert.strictEqual(input?.sourceId, fixSource);
        assert.strictEqual(input?.priority, "high");
        assert.deepStrictEqual(input?.labels, ["autopilot"]);
        assert.include(input?.title, process.execPath);
        assert.include(input?.title, merged.slice(0, 12));
        assert.include(input?.body, merged);
        assert.include(input?.body, "FAIL src/sum.test.ts");
        assert.notInclude(input?.body, "abcdef123456");
        const fixItem = { sourceId: fixSource, itemId: WorkItemId.make("fix-1") };
        assert.deepStrictEqual(failed.fixItem, fixItem);
        assert.deepStrictEqual(Option.getOrThrow(yield* recorded).fixItem, fixItem);

        const again = Option.getOrThrow(yield* run);
        assert.isFalse(again.passed);
        assert.lengthOf(work.created, 1);
        assert.deepStrictEqual(again.fixItem, fixItem);
      }).pipe(Effect.provide(layerFor(root, null, work)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("keeps an open fix item when main fails on a later commit", () =>
    Effect.gen(function* () {
      const { root, other } = yield* checkoutBehindOrigin;
      const work = fakeWork();
      yield* Effect.gen(function* () {
        yield* setMainCheck({
          mainCheckCommand: node("process.exit(1)"),
          pipeline: { start: "owner" },
        });
        const first = Option.getOrThrow(yield* run);
        // Labeled only where the project starts items by itself.
        assert.isUndefined(work.created[0]?.labels);
        yield* pushAnother(other);
        const later = Option.getOrThrow(yield* run);
        assert.notStrictEqual(later.commit, first.commit);
        assert.lengthOf(work.created, 1);
        assert.deepStrictEqual(later.fixItem, first.fixItem);

        // Once that item is done, a commit that still fails gets one of its own.
        work.statuses.set("fix-1", "done");
        yield* gitIn(other, [
          ...ada,
          "commit",
          "--no-verify",
          "--no-gpg-sign",
          "--allow-empty",
          "-m",
          "chore: again",
        ]);
        yield* gitIn(other, ["push", "origin", "main"]);
        const third = Option.getOrThrow(yield* run);
        assert.lengthOf(work.created, 2);
        assert.strictEqual(third.fixItem?.itemId, "fix-2");
      }).pipe(Effect.provide(layerFor(root, null, work)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  /** A failing check whose log names the commit it ran on, by the file only the later one has. */
  const failingByCommit = node(
    `console.error(require("fs").existsSync("LATER.md") ? "FAIL on the later commit" : "FAIL on the first commit"); process.exit(1);`,
  );

  it.live("comments once on a kept fix item for each later commit main fails on", () =>
    Effect.gen(function* () {
      const { root, other } = yield* checkoutBehindOrigin;
      const work = fakeWork();
      yield* Effect.gen(function* () {
        yield* setMainCheck({ mainCheckCommand: failingByCommit });
        const first = Option.getOrThrow(yield* run);
        assert.include(work.created[0]?.body, "FAIL on the first commit");
        // A failure on the commit the item was written for adds no comment.
        yield* run;
        assert.lengthOf(work.comments, 0);

        const later = yield* pushAnother(other);
        const second = Option.getOrThrow(yield* run);
        assert.strictEqual(second.commit, later);
        assert.deepStrictEqual(second.fixItem, first.fixItem);
        assert.lengthOf(work.created, 1);
        assert.lengthOf(work.comments, 1);
        const [comment] = work.comments;
        assert.strictEqual(comment?.itemId, "fix-1");
        assert.include(comment?.body, later);
        assert.include(comment?.body, "exited with code 1");
        assert.include(comment?.body, "FAIL on the later commit");
        assert.notInclude(comment?.body, "FAIL on the first commit");

        // A second failure on the same later commit adds no second comment.
        yield* run;
        assert.lengthOf(work.comments, 1);
        assert.lengthOf(work.created, 1);
      }).pipe(Effect.provide(layerFor(root, null, work)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("keeps the check and its fix item when the comment cannot be written", () =>
    Effect.gen(function* () {
      const { root, other } = yield* checkoutBehindOrigin;
      const work = fakeWork();
      work.failComments = true;
      yield* Effect.gen(function* () {
        yield* setMainCheck({ mainCheckCommand: failingByCommit });
        const first = Option.getOrThrow(yield* run);
        const later = yield* pushAnother(other);
        const second = Option.getOrThrow(yield* run);
        assert.isFalse(second.passed);
        assert.strictEqual(second.commit, later);
        assert.deepStrictEqual(second.fixItem, first.fixItem);
        const stored = Option.getOrThrow(yield* recorded);
        assert.strictEqual(stored.commit, later);
        assert.deepStrictEqual(stored.fixItem, first.fixItem);
        assert.lengthOf(work.created, 1);
        assert.lengthOf(work.comments, 0);
        assert.strictEqual(work.statuses.get("fix-1"), "todo");
      }).pipe(Effect.provide(layerFor(root, null, work)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("records a failure with no fix item when no source of the project creates items", () =>
    Effect.gen(function* () {
      const { root } = yield* checkoutBehindOrigin;
      const work = fakeWork();
      work.creates = false;
      yield* Effect.gen(function* () {
        yield* setMainCheck({ mainCheckCommand: node("process.exit(1)") });
        const failed = Option.getOrThrow(yield* run);
        assert.isFalse(failed.passed);
        assert.isUndefined(failed.fixItem);
        assert.lengthOf(work.created, 0);
      }).pipe(Effect.provide(layerFor(root, null, work)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("closes an unstarted fix item with a note once a check passes", () =>
    Effect.gen(function* () {
      const { root, merged } = yield* checkoutBehindOrigin;
      const work = fakeWork();
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-runs-" });
      yield* Effect.gen(function* () {
        // Fails on its first run and the run after it, then passes.
        yield* setMainCheck({ mainCheckCommand: countingCheck(folder, "n <= 2 ? 1 : 0") });
        assert.isDefined(Option.getOrThrow(yield* run).fixItem);

        const passed = Option.getOrThrow(yield* run);
        assert.isTrue(passed.passed);
        assert.isUndefined(passed.fixItem);
        assert.strictEqual(work.statuses.get("fix-1"), "cancelled");
        assert.lengthOf(work.comments, 1);
        assert.strictEqual(work.comments[0]?.itemId, "fix-1");
        assert.include(work.comments[0]?.body, merged);
      }).pipe(Effect.provide(layerFor(root, null, work)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("leaves a fix item that was started when a check passes", () =>
    Effect.gen(function* () {
      const { root } = yield* checkoutBehindOrigin;
      const work = fakeWork();
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-runs-" });
      yield* Effect.gen(function* () {
        // Fails on its first run and the run after it, then passes.
        yield* setMainCheck({ mainCheckCommand: countingCheck(folder, "n <= 2 ? 1 : 0") });
        yield* run;
        work.statuses.set("fix-1", "in_progress");
        assert.isTrue(Option.getOrThrow(yield* run).passed);
        assert.strictEqual(work.statuses.get("fix-1"), "in_progress");
        assert.lengthOf(work.comments, 0);
      }).pipe(Effect.provide(layerFor(root, null, work)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );
});

/**
 * A plain project folder holding `api` and `web`, each a checkout tracking its own `origin/main`
 * one commit behind it, as `checkoutBehindOrigin` makes one. Returns the folder and, by name, each
 * checkout, its other clone and the commit its origin holds.
 */
const projectOfTwo = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-two-" });
  const root = path.join(base, "project");
  yield* fileSystem.makeDirectory(root);
  const repositoryBehindOrigin = (name: string) =>
    Effect.gen(function* () {
      const origin = path.join(base, `${name}.git`);
      const checkout = path.join(root, name);
      const other = path.join(base, `${name}-other`);
      yield* gitIn(base, ["init", "--bare", "-b", "main", origin]);
      yield* gitIn(base, ["init", "-b", "main", checkout]);
      yield* fileSystem.writeFileString(path.join(checkout, "README.md"), `${name}\n`);
      yield* gitIn(checkout, ["add", "README.md"]);
      yield* gitIn(checkout, [...commitArgs, "chore: root"]);
      yield* gitIn(checkout, ["remote", "add", "origin", origin]);
      yield* gitIn(checkout, ["push", "-u", "origin", "main"]);
      yield* gitIn(base, ["clone", origin, other]);
      yield* fileSystem.writeFileString(path.join(other, "NEW.md"), "merged\n");
      yield* gitIn(other, ["add", "NEW.md"]);
      yield* gitIn(other, [...commitArgs, "feat: merged"]);
      yield* gitIn(other, ["push", "origin", "main"]);
      return { checkout, other, merged: yield* gitIn(other, ["rev-parse", "HEAD"]) };
    });
  const api = yield* repositoryBehindOrigin("api");
  const web = yield* repositoryBehindOrigin("web");
  return { root, api, web };
});

/** Each local branch of a repository. */
const branches = (repository: string) =>
  gitIn(repository, ["for-each-ref", "--format=%(refname)", "refs/heads"]).pipe(
    Effect.map((list) => list.split("\n").filter(Boolean)),
  );

/** Asserts that only the checkout itself is left in each repository, on `main` alone. */
const nothingLeftIn = (...repositories: ReadonlyArray<string>) =>
  Effect.forEach(repositories, (repository) =>
    Effect.gen(function* () {
      assert.lengthOf(yield* worktrees(repository), 1);
      assert.deepStrictEqual(yield* branches(repository), ["refs/heads/main"]);
    }),
  );

/** A check that counts its runs in `folder` and needs both repositories' merged commits. */
const bothMergedCheck = (folder: string, exitOn = "0") =>
  node(
    `const fs = require("fs");
     const file = ${JSON.stringify(folder)} + "/runs";
     fs.appendFileSync(file, "run\\n");
     if (!fs.existsSync("api/NEW.md") || !fs.existsSync("web/NEW.md")) process.exit(9);
     console.log("both are green");
     process.exit(${exitOn});`,
  );

describe("FactoryMainCheck.run in a project of several repositories", () => {
  it.live("runs once in a workspace of both repositories at their fetched tips", () =>
    Effect.gen(function* () {
      const { root, api, web } = yield* projectOfTwo;
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-runs-" });
      yield* Effect.gen(function* () {
        yield* setMainCheck({ mainCheckCommand: bothMergedCheck(folder) });
        const result = Option.getOrThrow(yield* run);
        const repositories = [
          { name: "api", commit: api.merged },
          { name: "web", commit: web.merged },
        ];
        assert.deepInclude(result, {
          commit: workspaceIdentity(repositories),
          passed: true,
          code: 0,
          repositories,
        });
        assert.strictEqual(yield* runCount(folder), 1);
        assert.include(yield* readLog(result.logPath), "both are green");
        assert.deepStrictEqual(yield* recorded, Option.some(result));
        yield* nothingLeftIn(api.checkout, web.checkout);
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("skips a queued check when neither repository moved, and runs one when one did", () =>
    Effect.gen(function* () {
      const { root, api, web } = yield* projectOfTwo;
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-runs-" });
      yield* Effect.gen(function* () {
        yield* setMainCheck({ mainCheckCommand: bothMergedCheck(folder) });
        const first = Option.getOrThrow(yield* run);
        assert.isTrue(first.passed);

        // Neither moved: nothing runs and the passed result stands.
        assert.deepStrictEqual(yield* queued, Option.some(first));
        assert.strictEqual(yield* runCount(folder), 1);

        // One moved: the set is a new one, checked again.
        const later = yield* pushAnother(web.other);
        const next = Option.getOrThrow(yield* queued);
        assert.strictEqual(yield* runCount(folder), 2);
        assert.isTrue(next.passed);
        assert.notStrictEqual(next.commit, first.commit);
        assert.deepStrictEqual(next.repositories, [
          { name: "api", commit: api.merged },
          { name: "web", commit: later },
        ]);
        assert.deepStrictEqual(yield* recorded, Option.some(next));
        yield* nothingLeftIn(api.checkout, web.checkout);
      }).pipe(Effect.provide(layerFor(root)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.live("writes one fix item naming both commits when the check fails", () =>
    Effect.gen(function* () {
      const { root, api, web } = yield* projectOfTwo;
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-main-runs-" });
      const work = fakeWork();
      yield* Effect.gen(function* () {
        yield* setMainCheck({ mainCheckCommand: bothMergedCheck(folder, "1") });
        const failed = Option.getOrThrow(yield* run);
        assert.deepInclude(failed, { passed: false, code: 1 });
        // It ran once more, in a fresh workspace each time.
        assert.strictEqual(yield* runCount(folder), 2);
        assert.lengthOf(work.created, 1);
        const [input] = work.created;
        assert.include(input?.title, "across the project's repositories");
        assert.include(input?.body, `\`api\`: ${api.merged}`);
        assert.include(input?.body, `\`web\`: ${web.merged}`);
        assert.deepStrictEqual(failed.fixItem, {
          sourceId: fixSource,
          itemId: WorkItemId.make("fix-1"),
        });
        yield* nothingLeftIn(api.checkout, web.checkout);

        // Failing on the same set again writes no second one.
        yield* run;
        assert.lengthOf(work.created, 1);
        yield* nothingLeftIn(api.checkout, web.checkout);
      }).pipe(Effect.provide(layerFor(root, null, work)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );
});
