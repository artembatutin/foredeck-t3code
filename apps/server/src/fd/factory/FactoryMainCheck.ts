import { ProjectId } from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as FactorySettings from "./FactorySettings.ts";
import { fetchedUpstream } from "./git/startBase.ts";
import type { StoredMainCheck } from "./persistence/FactorySettingsStore.ts";
import type * as FactoryEvidence from "./verify/FactoryEvidence.ts";
import * as FactoryVerifyRunner from "./verify/FactoryVerifyRunner.ts";

/**
 * The main check could not run: the project is not stored, its base branch's commit could not be
 * read, or its worktree could not be added. Nothing is recorded; Git's failure stays in `cause`.
 */
export class FactoryMainCheckError extends Schema.TaggedError<FactoryMainCheckError>()(
  "FactoryMainCheckError",
  {
    projectId: ProjectId,
    reason: Schema.Literals(["no_project", "no_commit", "worktree"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "no_project":
        return `Factory cannot run the main check of project ${this.projectId}: it is not stored.`;
      case "no_commit":
        return `Factory could not read the base branch's commit for the main check of project ${this.projectId}.`;
      case "worktree":
        return `Factory could not add a worktree for the main check of project ${this.projectId}.`;
    }
  }
}

export type FactoryMainCheckRunError =
  | FactoryMainCheckError
  | FactorySettings.FactorySettingsStorageError
  | ProjectStore.ProjectStoreV2Error
  | FactoryVerifyRunner.FactoryVerifyCommandError
  | FactoryVerifyRunner.FactoryVerifyShellRequiredError
  | FactoryEvidence.FactoryEvidenceError;

/**
 * Whether a main check's first run is run once more on the same commit before its result is
 * recorded: only when it failed without timing out, since a timeout already used the whole limit.
 */
export const runsAgain = (ended: { readonly code: number | null; readonly timedOut: boolean }) =>
  !ended.timedOut && ended.code !== 0;

/**
 * Runs a project's main check: its Main check command on the base branch's latest commit, in a
 * fresh detached worktree removed afterwards, once more when it fails (see `runsAgain`). While the
 * last one recorded failed, a scheduled next starts nothing (see `FactoryService.startNext`).
 */
export class FactoryMainCheck extends Context.Service<
  FactoryMainCheck,
  {
    /**
     * Runs the check now and records its result, one run of a project at a time. The commit is the
     * tip of the remote branch the checkout tracks, freshly fetched, or the checkout's HEAD without
     * one. The setup command runs first when set, as for a delivery's worktree. None, running and
     * recording nothing, when the project sets no main check.
     */
    readonly run: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<StoredMainCheck>, FactoryMainCheckRunError>;
  }
>()("t3/fd/factory/FactoryMainCheck") {}

const make = Effect.gen(function* () {
  const settings = yield* FactorySettings.FactorySettings;
  const runner = yield* FactoryVerifyRunner.FactoryVerifyRunner;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const locks = yield* KeyedLock.make<ProjectId>();

  const execute = (cwd: string, operation: string, args: ReadonlyArray<string>) =>
    git.execute({ operation, cwd, args, allowNonZeroExit: true, timeoutMs: 120_000 });

  /** A detached worktree of `commit`, removed with its folder when the scope closes. */
  const worktreeOf = (projectId: ProjectId, root: string, commit: string) =>
    Effect.acquireRelease(
      Effect.gen(function* () {
        const directory = yield* fileSystem
          .makeTempDirectory({ prefix: "t3-factory-main-" })
          .pipe(
            Effect.mapError(
              (cause) => new FactoryMainCheckError({ projectId, reason: "worktree", cause }),
            ),
          );
        const added = yield* execute(root, "FactoryMainCheck.addWorktree", [
          "worktree",
          "add",
          "--detach",
          directory,
          commit,
        ]).pipe(Effect.exit);
        if (added._tag === "Failure" || added.value.exitCode !== 0) {
          yield* fileSystem.remove(directory, { recursive: true }).pipe(Effect.ignore);
          return yield* new FactoryMainCheckError({
            projectId,
            reason: "worktree",
            ...(added._tag === "Failure" ? { cause: added.cause } : {}),
          });
        }
        return directory;
      }),
      (directory) =>
        execute(root, "FactoryMainCheck.removeWorktree", [
          "worktree",
          "remove",
          "--force",
          directory,
        ]).pipe(
          Effect.andThen(fileSystem.remove(directory, { recursive: true, force: true })),
          Effect.catchCause((cause) =>
            Effect.logWarning("factory could not remove a main check worktree", cause),
          ),
        ),
    );

  const runLocked = Effect.fn("FactoryMainCheck.runLocked")(function* (projectId: ProjectId) {
    const { mainCheckCommand, setupCommand, limits } = yield* settings.get(projectId);
    if (mainCheckCommand === null) return Option.none<StoredMainCheck>();
    const project = Option.getOrUndefined(yield* projects.get(projectId));
    if (project === undefined) {
      return yield* new FactoryMainCheckError({ projectId, reason: "no_project" });
    }
    const root = project.workspaceRoot;
    const upstream = yield* fetchedUpstream(root).pipe(
      Effect.provideService(GitVcsDriver.GitVcsDriver, git),
    );
    const ref = upstream ?? "HEAD";
    const read = yield* execute(root, "FactoryMainCheck.commit", [
      "rev-parse",
      "--verify",
      "--quiet",
      `${ref}^{commit}`,
    ]).pipe(
      Effect.mapError(
        (cause) => new FactoryMainCheckError({ projectId, reason: "no_commit", cause }),
      ),
    );
    const commit = read.stdout.trim();
    if (read.exitCode !== 0 || commit.length === 0) {
      return yield* new FactoryMainCheckError({ projectId, reason: "no_commit" });
    }
    const runOnce = Effect.scoped(
      Effect.flatMap(worktreeOf(projectId, root, commit), (worktreePath) =>
        runner.mainCheck({
          projectId,
          worktreePath,
          commands: setupCommand === null ? [mainCheckCommand] : [setupCommand, mainCheckCommand],
          timeoutMinutes: limits.verifyTimeoutMinutes,
        }),
      ),
    );
    const first = yield* runOnce;
    let ended = first;
    if (runsAgain(first)) {
      yield* Effect.logWarning("factory main check failed, running it once more", {
        commit,
        logPath: first.logPath,
      });
      ended = yield* runOnce;
      if (ended.code === 0 && !ended.timedOut) {
        yield* Effect.logWarning("factory main check passed on its second run", {
          commit,
          logPath: ended.logPath,
        });
      }
    }
    const result: StoredMainCheck = {
      commit,
      passed: !ended.timedOut && ended.code === 0,
      code: ended.code,
      timedOut: ended.timedOut,
      finishedAt: DateTime.formatIso(yield* DateTime.now),
      logPath: ended.logPath,
    };
    yield* settings.recordMainCheck(projectId, result);
    return Option.some(result);
  });

  return FactoryMainCheck.of({
    run: Effect.fn("FactoryMainCheck.run")((projectId) =>
      locks.withLock(projectId, runLocked(projectId)),
    ),
  });
});

export const layer = Layer.effect(FactoryMainCheck, make);
