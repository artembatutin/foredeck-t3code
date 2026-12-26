// oxlint-disable-next-line effecttsgo/node-builtin-import -- a workspace identity hashes synchronously.
import * as NodeCrypto from "node:crypto";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { type FactoryCommand, factoryMainCheckCommand } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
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
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import { type WorkActor, WorkService } from "../work-management/index.ts";
import * as FactorySettings from "./FactorySettings.ts";
import * as FactoryStartSignals from "./FactoryStartSignals.ts";
import { fetchedUpstream } from "./git/startBase.ts";
import { resolveSetupCommand } from "./lockfileSetup.ts";
import { workspaceRepositoryName } from "./git/deliveryWorkspace.ts";
import {
  type MainCheckRepository,
  mainFixClosedNote,
  mainFixFailedAgainNote,
  mainFixInput,
} from "./mainFix.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import type { StoredMainCheck } from "./persistence/FactorySettingsStore.ts";
import type * as FactoryEvidence from "./verify/FactoryEvidence.ts";
import * as FactoryVerifyRunner from "./verify/FactoryVerifyRunner.ts";
import { boundBlockLog, readLogTail } from "./verify/logTail.ts";

/**
 * The main check could not run: the project is not stored, its base branch's commit (or a
 * repository's, in a project of several) could not be read, or its worktree or workspace could
 * not be laid out. Nothing is recorded; Git's failure stays in `cause`.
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
 * The variable a main check's commands get: the last commit whose main check passed, or empty
 * when none did. A command that tests only a branch's changes can compare with it instead.
 */
export const LAST_PASSED_ENV = "FACTORY_MAIN_CHECK_LAST_PASSED";

/** The last commit a recorded check passed on, through any failure after it. */
const lastPassedOf = (stored: StoredMainCheck | undefined) =>
  stored === undefined ? undefined : stored.passed ? stored.commit : stored.lastPassedCommit;

/**
 * The variable for a check of `commit`: empty when no check passed or the last pass was on
 * `commit` itself, so a check run again there compares with its first parent, not with itself.
 */
const lastPassedEnv = (stored: StoredMainCheck | undefined, commit: string) => {
  const passed = lastPassedOf(stored);
  return { [LAST_PASSED_ENV]: passed === undefined || passed === commit ? "" : passed };
};

/**
 * The identity of a workspace's main check: one value for its repositories at their commits, so
 * an unchanged set is the same check and any moved repository a new one.
 */
export const workspaceIdentity = (repositories: ReadonlyArray<MainCheckRepository>) =>
  NodeCrypto.createHash("sha1")
    .update(repositories.map(({ name, commit }) => `${name}\0${commit}\n`).join(""))
    .digest("hex");

/** Factory writes and closes a project's main fix items under this actor, which is not an agent's. */
const fixWriter = (projectId: ProjectId): WorkActor => ({
  id: `factory:main-check:${projectId}`,
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "Factory",
});

/** Work statuses an item no longer needs doing in. */
const closed = (status: string) => status === "done" || status === "cancelled";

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
 * Runs a project's main check in a fresh worktree of the base branch's latest commit, or of every
 * repository's in a project of several, once more when it fails. A failure holds scheduled starts
 * (see `FactoryService.startNext`) except the one fix item it writes per failing commit, closed
 * once a check passes if nothing started it. What is pending is held in memory only.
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
  const work = yield* WorkService.WorkService;
  const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
  const fileSystem = yield* FileSystem.FileSystem;
  const fileContext = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const path = yield* Path.Path;
  // Always in a server; a test without it checks every project as a single repository.
  const taskFolders = Option.getOrUndefined(yield* Effect.serviceOption(TaskFolders.TaskFolders));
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

  /**
   * The repositories a check spans in a project of several, as core lays them out: the project
   * folder's own first when it is one, then each it tracks. Null for a project of one.
   */
  const workspaceRepositories = Effect.fn("FactoryMainCheck.workspaceRepositories")(function* (
    projectId: ProjectId,
  ) {
    if (taskFolders === undefined) return null;
    const plan = yield* taskFolders
      .plan({ projectId })
      .pipe(
        Effect.mapError(
          (cause) => new FactoryMainCheckError({ projectId, reason: "worktree", cause }),
        ),
      );
    if (plan === null || plan.trackedRepositories.length === 0) return null;
    return {
      layout: taskFolders,
      projectRoot: plan.projectRoot,
      paths: [...(plan.projectIsRepository ? [plan.projectRoot] : []), ...plan.trackedRepositories],
      name: (target: string) =>
        workspaceRepositoryName(
          path,
          { projectPath: plan.projectRoot, root: plan.anchor },
          target,
          path.basename(target),
        ),
    };
  });

  /**
   * A workspace of every repository, each checked out at its tip in `tips` on one branch name
   * made for the check: removed with its folder, record and branches when the scope closes.
   */
  const workspaceOf = (
    projectId: ProjectId,
    layout: TaskFolders.TaskFolders["Service"],
    projectRoot: string,
    tips: ReadonlyArray<{ readonly path: string; readonly commit: string }>,
    identity: string,
  ) => {
    const failed = (cause?: unknown) =>
      new FactoryMainCheckError({
        projectId,
        reason: "worktree",
        ...(cause === undefined ? {} : { cause }),
      });
    const tracked = tips.filter((tip) => tip.path !== projectRoot);
    const projectTip = tips.find((tip) => tip.path === projectRoot)?.commit ?? "HEAD";
    return Effect.acquireRelease(
      Effect.gen(function* () {
        const plan = yield* layout
          .plan({ projectId, repositories: tracked.map((tip) => ({ path: tip.path })) })
          .pipe(Effect.mapError(failed));
        // The project stopped tracking its repositories since they were read.
        if (plan === null) return yield* failed();
        return yield* layout
          .create({
            plan,
            branch: `factory-main-check-${identity.slice(0, 12)}`,
            projectStart: { refName: projectTip, baseRefName: projectTip },
            repositoryStarts: tracked.map((tip) => ({ path: tip.path, baseRef: tip.commit })),
            startFromOrigin: false,
            projectCommands: "permitted",
          })
          .pipe(Effect.mapError(failed));
      }),
      (created) =>
        layout
          .remove({
            root: created.taskFolder.root,
            force: true,
            forget: true,
            projectCommands: "permitted",
            deleteBranch: created.branch,
          })
          .pipe(
            Effect.flatMap(({ kept }) =>
              kept.length === 0
                ? Effect.void
                : Effect.logWarning("factory could not remove all of a main check workspace", {
                    kept,
                  }),
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning("factory could not remove a main check workspace", cause),
            ),
          ),
    );
  };

  /** The commit `ref` names in `cwd`; fails when it names none. */
  const commitOf = (projectId: ProjectId, cwd: string, ref: string) =>
    execute(cwd, "FactoryMainCheck.commit", [
      "rev-parse",
      "--verify",
      "--quiet",
      `${ref}^{commit}`,
    ]).pipe(
      Effect.mapError(
        (cause) => new FactoryMainCheckError({ projectId, reason: "no_commit", cause }),
      ),
      Effect.flatMap((read) => {
        const commit = read.stdout.trim();
        return read.exitCode !== 0 || commit.length === 0
          ? Effect.fail(new FactoryMainCheckError({ projectId, reason: "no_commit" }))
          : Effect.succeed(commit);
      }),
    );

  /** The fetched tip of the branch `cwd` tracks, or its HEAD when it tracks none. */
  const tipOf = (projectId: ProjectId, cwd: string) =>
    fetchedUpstream(cwd).pipe(
      Effect.provideService(GitVcsDriver.GitVcsDriver, git),
      Effect.flatMap((upstream) => commitOf(projectId, cwd, upstream ?? "HEAD")),
    );

  /** Logs what a fix item's write or close could not do; the check's result stands without it. */
  const logged =
    (what: string) =>
    <A, E, R>(effect: Effect.Effect<A | undefined, E, R>) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(`factory could not ${what}`, cause).pipe(Effect.as(undefined)),
        ),
      );

  /** The end of a check's log, cut as a fix item quotes it; undefined when it cannot be read. */
  const tailOf = (checked: StoredMainCheck) =>
    readLogTail(checked.logPath).pipe(
      Effect.provideContext(fileContext),
      Effect.map(boundBlockLog),
      Effect.orElseSucceed(() => undefined),
    );

  /**
   * Comments on a kept fix item that main now fails on another commit, so its author reads the
   * current failure. Called only when the last check failed on a different commit, so one failing
   * commit gets one comment; a comment that cannot be written is logged and changes nothing else.
   */
  const noteFailedAgain = Effect.fn("FactoryMainCheck.noteFailedAgain")(function* (
    projectId: ProjectId,
    ref: WorkItemRef,
    failed: StoredMainCheck,
  ) {
    yield* work.addComment(fixWriter(projectId), {
      ref,
      body: mainFixFailedAgainNote({
        commit: failed.commit,
        code: failed.code,
        timedOut: failed.timedOut,
        tail: yield* tailOf(failed),
        repositories: failed.repositories,
      }),
      clientRequestId: `factory:main-fix-again:${projectId}:${failed.commit}`,
    });
    return undefined;
  }, logged("comment on a kept main fix item"));

  /**
   * The fix item of a check that failed on `commit`: the last check's when it failed on the same
   * commit, or is still open or unreadable, so main's one failure never gets two; else a new one.
   * A kept item gets a comment when main now fails on another commit. None when the project has
   * no source that creates items or the write failed.
   */
  const fixItemOf = Effect.fn("FactoryMainCheck.fixItemOf")(function* (input: {
    readonly projectId: ProjectId;
    readonly previous: StoredMainCheck | undefined;
    readonly command: FactoryCommand;
    readonly automatic: boolean;
    readonly failed: StoredMainCheck;
  }) {
    const { projectId, previous, failed } = input;
    const actor = fixWriter(projectId);
    const kept = previous?.passed === false ? previous.fixItem : undefined;
    if (kept !== undefined) {
      if (previous?.commit === failed.commit) return kept;
      const item = yield* Effect.option(work.getItem(actor, { ref: kept }));
      if (Option.isNone(item) || !closed(item.value.status)) {
        yield* noteFailedAgain(projectId, kept, failed);
        return kept;
      }
    }
    const { sources } = yield* work.listSources(actor, { projectId, includeDisconnected: false });
    const source = sources.find(({ capabilities }) => capabilities.create);
    if (source === undefined) {
      yield* Effect.logWarning("factory wrote no main fix item: no Work source creates items");
      return undefined;
    }
    const tail = yield* tailOf(failed);
    const created = yield* work.createItem(
      actor,
      mainFixInput({
        sourceId: source.sourceId,
        command: input.command,
        commit: failed.commit,
        code: failed.code,
        timedOut: failed.timedOut,
        tail,
        automatic: input.automatic,
        clientRequestId: `factory:main-fix:${projectId}:${failed.commit}`,
        repositories: failed.repositories,
      }),
    );
    yield* Effect.logInfo("factory wrote a main fix item", { item: created.ref.itemId });
    return created.ref;
  }, logged("write a main fix item"));

  /** Closes the fix item with a note when it is still to do and no delivery ever started it. */
  const closeFixItem = Effect.fn("FactoryMainCheck.closeFixItem")(function* (
    projectId: ProjectId,
    ref: WorkItemRef,
    passedOn: StoredMainCheck,
  ) {
    const actor = fixWriter(projectId);
    if ((yield* deliveries.listByItem(ref)).length > 0) return undefined;
    const item = yield* work.getItem(actor, { ref });
    if (item.status !== "todo") return undefined;
    const { sources } = yield* work.listSources(actor, { projectId, includeDisconnected: true });
    const statuses = sources.find(({ sourceId }) => sourceId === ref.sourceId)?.capabilities
      .statuses;
    yield* work.setStatus(actor, {
      ref,
      status: statuses?.includes("cancelled") === true ? "cancelled" : "done",
    });
    yield* work.addComment(actor, {
      ref,
      body: mainFixClosedNote(passedOn.commit, passedOn.repositories),
    });
    return undefined;
  }, logged("close a main fix item"));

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
    const several = yield* workspaceRepositories(projectId);
    const workspace =
      several === null
        ? null
        : {
            ...several,
            tips: yield* Effect.forEach(
              several.paths,
              (repositoryPath) =>
                Effect.map(tipOf(projectId, repositoryPath), (commit) => ({
                  path: repositoryPath,
                  name: several.name(repositoryPath),
                  commit,
                })),
              { concurrency: 4 },
            ),
          };
    const repositories = workspace?.tips.map(({ name, commit }) => ({ name, commit }));
    const commit =
      repositories === undefined ? yield* tipOf(projectId, root) : workspaceIdentity(repositories);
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
    // A workspace's commit is an identity, not a commit its commands could compare with.
    const env =
      repositories === undefined
        ? lastPassedEnv(Option.getOrUndefined(yield* settings.mainCheck(projectId)), commit)
        : undefined;
    const checkout =
      workspace === null
        ? worktreeOf(projectId, root, commit)
        : Effect.map(
            workspaceOf(projectId, workspace.layout, workspace.projectRoot, workspace.tips, commit),
            ({ taskFolder }) => taskFolder.projectPath,
          );
    const runOnce = Effect.scoped(
      Effect.flatMap(checkout, (worktreePath) =>
        resolveSetupCommand(setupCommand, worktreePath).pipe(
          Effect.provideContext(fileContext),
          Effect.flatMap((setup) =>
            runner.mainCheck({
              projectId,
              worktreePath,
              commands: setup === null ? [mainCheckCommand] : [setup, mainCheckCommand],
              timeoutMinutes: limits.verifyTimeoutMinutes,
              ...(env === undefined ? {} : { env }),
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
    const passed = !ended.timedOut && ended.code === 0;
    const previous = Option.getOrUndefined(yield* settings.mainCheck(projectId));
    const lastPassedCommit = passed ? commit : lastPassedOf(previous);
    const checked: StoredMainCheck = {
      commit,
      passed,
      code: ended.code,
      timedOut: ended.timedOut,
      finishedAt: DateTime.formatIso(yield* DateTime.now),
      logPath: ended.logPath,
      ...(repositories === undefined ? {} : { repositories }),
      ...(repositories === undefined && lastPassedCommit !== undefined ? { lastPassedCommit } : {}),
    };
    const fixItem = checked.passed
      ? undefined
      : yield* fixItemOf({
          projectId,
          previous,
          command: mainCheckCommand,
          automatic: saved.pipeline.start === "automatic",
          failed: checked,
        });
    const result: StoredMainCheck = fixItem === undefined ? checked : { ...checked, fixItem };
    yield* settings.recordMainCheck(projectId, result);
    // Before the signal, which would otherwise start the item as any other once the hold ends.
    if (checked.passed && previous?.fixItem !== undefined) {
      yield* closeFixItem(projectId, previous.fixItem, checked);
    }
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
