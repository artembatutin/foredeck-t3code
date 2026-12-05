import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import { FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as FactoryMainCheck from "./FactoryMainCheck.ts";
import { runsAgain } from "./FactoryMainCheck.ts";
import * as FactorySettings from "./FactorySettings.ts";
import * as Factory from "./index.ts";
import * as FactoryEvidence from "./verify/FactoryEvidence.ts";
import * as FactoryVerifyRunner from "./verify/FactoryVerifyRunner.ts";

const projectId = ProjectId.make("project-main-check");
const decodeSettings = Schema.decodeUnknownSync(FactoryProjectSettings);

/** A command that runs `script` with the current Node executable. */
const node = (script: string) => ({ executable: process.execPath, args: ["-e", script] });

/** The main check over real git and processes, for a project rooted at `workspaceRoot`. */
const layerFor = (workspaceRoot: string) =>
  FactoryMainCheck.layer.pipe(
    Layer.provide(
      FactoryVerifyRunner.layer.pipe(
        Layer.provide(FactoryEvidence.layer),
        Layer.provide(ProcessRunner.layer),
      ),
    ),
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        get: (id) =>
          Effect.succeed(
            id === projectId
              ? Option.some({ workspaceRoot } as ProjectStore.ProjectRow)
              : Option.none(),
          ),
      }),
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
  return { root, head, merged };
});

const setMainCheck = (settings: Partial<Record<string, unknown>>) =>
  Effect.flatMap(FactorySettings.FactorySettings, (service) =>
    service.set(projectId, decodeSettings({ verifyCommand: node("process.exit(0)"), ...settings })),
  );

const run = Effect.flatMap(FactoryMainCheck.FactoryMainCheck, (check) => check.run(projectId));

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

  it.live("runs and records nothing for a project without a main check", () =>
    Effect.gen(function* () {
      const { root } = yield* checkoutBehindOrigin;
      yield* Effect.gen(function* () {
        yield* setMainCheck({});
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
});
