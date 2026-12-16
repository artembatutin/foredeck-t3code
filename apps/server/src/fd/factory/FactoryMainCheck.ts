import { ProjectId } from "@t3tools/contracts";
import { factoryMainCheckCommand } from "@t3tools/contracts/fd/factory";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as FactorySettings from "./FactorySettings.ts";
import * as FactoryStartSignals from "./FactoryStartSignals.ts";
import { fetchedUpstream } from "./git/startBase.ts";
import { resolveSetupCommand } from "./lockfileSetup.ts";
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
 * Whether a queued main check is skipped: only when the last recorded check passed on `tip`, so a
 * run there could only repeat its answer. A failure or timeout on the same commit runs again.
 */
export const alreadyPassed = (stored: Option.Option<StoredMainCheck>, tip: string) =>
  Option.isSome(stored) && stored.value.passed && stored.value.commit === tip;

/**
 * A project's main checks asked for and not yet ended, the commit the running one checks, and when
 * the first of them was asked for.
 */
interface Pending {
  readonly count: number;
  readonly commit: string | null;
  readonly startedAt: string;
}

/** What clients see of a pending check. */
const visible = (entry: Pending | undefined) =>
  entry === undefined ? undefined : `${entry.commit ?? ""}@${entry.startedAt}`;

/**
 * Runs a project's main check: its Main check command on the base branch's latest commit, in a
 * fresh detached worktree removed afterwards, once more when it fails (see `runsAgain`). While the
 * last one recorded failed, or while one is asked for and not yet ended, a scheduled next starts
 * nothing (see `FactoryService.startNext`). What is pending is held in memory only.
 */
export class FactoryMainCheck extends Context.Service<
  FactoryMainCheck,
  {
    /**
     * Runs the check now and records it, on the fetched tip of the tracked branch (or HEAD), after
     * the setup command; None when the project sets none. With `skipPassed`, as the worker's check
     * after a merge, a tip the last recorded check passed on runs nothing: it returns that result
     * and signals the next start. `start` omits it and always runs.
     */
    readonly run: (
      projectId: ProjectId,
      options?: { readonly skipPassed?: boolean; readonly marked?: boolean },
    ) => Effect.Effect<Option.Option<StoredMainCheck>, FactoryMainCheckRunError>;
    /**
     * Marks a check as asked for before it is queued. A run is pending from its call to its end,
     * before its start signal; one called `marked` ends the caller's mark instead of adding one.
     */
    readonly mark: (projectId: ProjectId) => Effect.Effect<void>;
    /** Takes back a `mark` whose check will not be queued. */
    readonly unmark: (projectId: ProjectId) => Effect.Effect<void>;
    /**
     * **Check main now**: starts a check in the service's own scope, as `run` without
     * `skipPassed`, and returns at once. Starts nothing while one is pending for the project or
     * when it sets no command. A check that could not run is logged.
     */
    readonly start: (
      projectId: ProjectId,
    ) => Effect.Effect<void, FactorySettings.FactorySettingsStorageError>;
    /**
     * A check asked for and not yet ended, with the commit it checks once read and when it was
     * asked for; none otherwise.
     */
    readonly pending: (
      projectId: ProjectId,
    ) => Effect.Effect<
      Option.Option<{ readonly commit: string | null; readonly startedAt: string }>
    >;
    /** Moves when a project's pending check appears, reads its commit, or ends. */
    readonly changes: Stream.Stream<number>;
  }
>()("t3/fd/factory/FactoryMainCheck") {}

const make = Effect.gen(function* () {
  const settings = yield* FactorySettings.FactorySettings;
  const runner = yield* FactoryVerifyRunner.FactoryVerifyRunner;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const signals = yield* FactoryStartSignals.FactoryStartSignals;
  const fileSystem = yield* FileSystem.FileSystem;
  const fileContext = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const locks = yield* KeyedLock.make<ProjectId>();
  const pending = yield* Ref.make(new Map<ProjectId, Pending>());
  const epoch = yield* SubscriptionRef.make(0);
  const scope = yield* Effect.scope;

  /** Applies `edit` to the project's entry; true, and the epoch moved, when clients see a change. */
  const updateEntry = Effect.fn("FactoryMainCheck.updateEntry")(function* (
    projectId: ProjectId,
    edit: (entry: Pending | undefined, now: string) => Pending | undefined,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const changed = yield* Ref.modify(pending, (current) => {
      const before = current.get(projectId);
      const after = edit(before, now);
      if (after === before) return [false, current] as const;
      const next = new Map(current);
      if (after === undefined) next.delete(projectId);
      else next.set(projectId, after);
      return [visible(before) !== visible(after), next] as const;
    });
    if (changed) yield* SubscriptionRef.update(epoch, (value) => value + 1);
    return changed;
  });

  const mark = (projectId: ProjectId) =>
    updateEntry(projectId, (entry, now) => ({
      count: (entry?.count ?? 0) + 1,
      commit: entry?.commit ?? null,
      startedAt: entry?.startedAt ?? now,
    })).pipe(Effect.asVoid);
  const unmark = (projectId: ProjectId) =>
    updateEntry(projectId, (entry) => {
      const count = (entry?.count ?? 0) - 1;
      // The commit was the ended run's; one still queued has not read its own.
      return entry !== undefined && count > 0 ? { ...entry, count, commit: null } : undefined;
    }).pipe(Effect.asVoid);
  const checking = (projectId: ProjectId, commit: string) =>
    updateEntry(projectId, (entry) => (entry === undefined ? entry : { ...entry, commit }));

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

  const runLocked = Effect.fn("FactoryMainCheck.runLocked")(function* (
    projectId: ProjectId,
    skipPassed: boolean,
    end: Effect.Effect<void>,
  ) {
    const saved = yield* settings.get(projectId);
    const { setupCommand, limits } = saved;
    const mainCheckCommand = factoryMainCheckCommand(saved);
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
    yield* checking(projectId, commit);
    if (skipPassed) {
      const stored = yield* settings.mainCheck(projectId);
      if (alreadyPassed(stored, commit)) {
        yield* Effect.logInfo("factory main check skipped: it already passed on this commit", {
          commit,
        });
        yield* end;
        yield* signals.signal(projectId);
        return stored;
      }
    }
    const runOnce = Effect.scoped(
      Effect.flatMap(worktreeOf(projectId, root, commit), (worktreePath) =>
        resolveSetupCommand(setupCommand, worktreePath).pipe(
          Effect.provideContext(fileContext),
          Effect.flatMap((setup) =>
            runner.mainCheck({
              projectId,
              worktreePath,
              commands: setup === null ? [mainCheckCommand] : [setup, mainCheckCommand],
              timeoutMinutes: limits.verifyTimeoutMinutes,
            }),
          ),
        ),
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
    // Ended after the result is stored and before the signal, so the attempt it makes neither
    // reads the older result nor finds this check pending.
    yield* end;
    yield* signals.signal(projectId);
    return Option.some(result);
  });

  const run = Effect.fn("FactoryMainCheck.run")(function* (
    projectId: ProjectId,
    options?: { readonly skipPassed?: boolean; readonly marked?: boolean },
  ) {
    if (options?.marked !== true) yield* mark(projectId);
    let ended = false;
    const end = Effect.suspend(() => {
      if (ended) return Effect.void;
      ended = true;
      return unmark(projectId);
    });
    return yield* locks
      .withLock(projectId, runLocked(projectId, options?.skipPassed === true, end))
      .pipe(Effect.ensuring(end));
  });

  return FactoryMainCheck.of({
    run,
    start: Effect.fn("FactoryMainCheck.start")(function* (projectId) {
      if (factoryMainCheckCommand(yield* settings.get(projectId)) === null) return;
      const marked = yield* updateEntry(projectId, (entry, now) =>
        entry === undefined ? { count: 1, commit: null, startedAt: now } : entry,
      );
      if (!marked) return;
      yield* run(projectId, { marked: true }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("factory could not run the main check", cause),
        ),
        Effect.forkIn(scope),
      );
    }),
    mark: Effect.fn("FactoryMainCheck.mark")(mark),
    unmark: Effect.fn("FactoryMainCheck.unmark")(unmark),
    pending: Effect.fn("FactoryMainCheck.pending")(function* (projectId) {
      const entry = (yield* Ref.get(pending)).get(projectId);
      return entry === undefined
        ? Option.none()
        : Option.some({ commit: entry.commit, startedAt: entry.startedAt });
    }),
    changes: SubscriptionRef.changes(epoch),
  });
});

export const layer = Layer.effect(FactoryMainCheck, make);
