import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { FactoryCommand, FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as FactoryChanges from "./FactoryChanges.ts";
import * as FactoryStartSignals from "./FactoryStartSignals.ts";
import * as FactorySettingsStore from "./persistence/FactorySettingsStore.ts";
import type { StoredMainCheck } from "./persistence/FactorySettingsStore.ts";
import { pipelines } from "./pipeline/definitions.ts";
import { resolveVerifyCommand } from "./verifyScript.ts";

/** Reading or writing a project's settings failed; the store's failure stays in `cause`. */
export class FactorySettingsStorageError extends Schema.TaggedError<FactorySettingsStorageError>()(
  "FactorySettingsStorageError",
  {
    operation: Schema.Literals(["get", "set", "get main check", "set main check"]),
    projectId: ProjectId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.operation === "get" || this.operation === "set"
      ? `Factory could not ${this.operation} the settings of project ${this.projectId}.`
      : `Factory could not ${this.operation === "get main check" ? "read" : "store"} the main check of project ${this.projectId}.`;
  }
}

export class FactoryUnknownPipelineError extends Schema.TaggedError<FactoryUnknownPipelineError>()(
  "FactoryUnknownPipelineError",
  { projectId: ProjectId, pipelineId: Schema.String },
) {
  override get message(): string {
    return `Factory pipeline '${this.pipelineId}' does not exist on this server.`;
  }
}

/**
 * The pipeline reviews nothing (`no_review`: the built-in review off and no reviewer), or two of
 * its reviewers share an id, which names a reviewer's pass.
 */
export class FactoryPipelineInvalidError extends Schema.TaggedError<FactoryPipelineInvalidError>()(
  "FactoryPipelineInvalidError",
  { projectId: ProjectId, reason: Schema.Literals(["no_review", "duplicate_reviewer"]) },
) {
  override get message(): string {
    return this.reason === "no_review"
      ? `The Factory pipeline of project ${this.projectId} needs the code review or a reviewer.`
      : `Two reviewers in the Factory pipeline of project ${this.projectId} share an id.`;
  }
}

/** The key and slug a parent branch pattern is tried with before it is saved. */
const SAMPLE_PARENT = { key: "FD-12", slug: "add-the-export-menu" } as const;

/** The parent branch pattern gives, for a sample parent, a name Git refuses as a branch. */
export class FactoryBranchPatternInvalidError extends Schema.TaggedError<FactoryBranchPatternInvalidError>()(
  "FactoryBranchPatternInvalidError",
  { projectId: ProjectId, pattern: Schema.String, sample: Schema.String },
) {
  override get message(): string {
    return `The parent branch pattern "${this.pattern}" cannot name a Git branch: for key ${SAMPLE_PARENT.key} and slug ${SAMPLE_PARENT.slug} it gives "${this.sample}", which Git refuses as a branch name.`;
  }
}

/** A delivery cannot start until the project has a verify command, saved or its own script. */
export class FactoryVerifyCommandMissingError extends Schema.TaggedError<FactoryVerifyCommandMissingError>()(
  "FactoryVerifyCommandMissingError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Set a verify command in the Factory settings of project ${this.projectId} before starting a delivery.`;
  }
}

/** Settings a delivery can run with. */
export type FactoryDeliverySettings = FactoryProjectSettings & {
  readonly verifyCommand: FactoryCommand;
};

const defaults = Schema.decodeSync(FactoryProjectSettings)({});

/**
 * A project's Factory settings. Transports, the worker and `FactoryService` use this rather than
 * the store: it supplies the defaults for a project that has none and refuses settings this
 * server cannot run.
 */
export class FactorySettings extends Context.Service<
  FactorySettings,
  {
    /** The stored settings, or the defaults when the project has none. Never writes. */
    readonly get: (
      projectId: ProjectId,
    ) => Effect.Effect<FactoryProjectSettings, FactorySettingsStorageError>;
    /**
     * The verify command saved now and when the settings holding it were last saved, at or after
     * that command was; no time before the project's settings are first set.
     */
    readonly savedVerify: (projectId: ProjectId) => Effect.Effect<
      {
        readonly verifyCommand: FactoryCommand | null;
        readonly savedAt: string | undefined;
      },
      FactorySettingsStorageError
    >;
    /**
     * Replaces the project's settings. Once stored, the change epoch moves, so every client
     * showing them refetches; a refused write moves nothing. A different main check command
     * forgets the last main check's result in the same write. Settings that start automatically,
     * and a forgotten result, signal a start (see `FactoryStartSignals`).
     */
    readonly set: (
      projectId: ProjectId,
      settings: FactoryProjectSettings,
    ) => Effect.Effect<
      void,
      | FactorySettingsStorageError
      | FactoryUnknownPipelineError
      | FactoryPipelineInvalidError
      | FactoryBranchPatternInvalidError
    >;
    /**
     * The settings a delivery runs with. With no verify command saved, the project's own script
     * named verify, check or test, read from `root` (a delivery's worktree) or else the project's
     * checkout, each time this is asked. Refuses a project with neither.
     */
    readonly requireDeliverySettings: (
      projectId: ProjectId,
      root?: string,
    ) => Effect.Effect<
      FactoryDeliverySettings,
      FactorySettingsStorageError | FactoryVerifyCommandMissingError
    >;
    /** The project's last main check; none before its first. */
    readonly mainCheck: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<StoredMainCheck>, FactorySettingsStorageError>;
    /**
     * Stores the project's last main check, moving the change epoch. `FactoryMainCheck` signals
     * the start once the check is no longer pending.
     */
    readonly recordMainCheck: (
      projectId: ProjectId,
      result: StoredMainCheck,
    ) => Effect.Effect<void, FactorySettingsStorageError>;
  }
>()("t3/fd/factory/FactorySettings") {}

const sameCommand = Schema.toEquivalence(Schema.NullOr(FactoryCommand));

const make = Effect.gen(function* () {
  const store = yield* FactorySettingsStore.FactorySettingsStore;
  const changes = yield* FactoryChanges.FactoryChanges;
  const signals = yield* FactoryStartSignals.FactoryStartSignals;
  // The server always provides these; without them only a saved verify command counts.
  const projects = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
  const path = yield* Effect.serviceOption(Path.Path);
  const git = yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver);

  /** Whether Git takes the pattern, filled in for a sample parent, as a branch name. */
  const checkParentBranchPattern = Effect.fn("FactorySettings.checkParentBranchPattern")(function* (
    projectId: ProjectId,
    pattern: string,
  ) {
    if (Option.isNone(git)) return;
    const sample = pattern
      .replaceAll("{key}", SAMPLE_PARENT.key)
      .replaceAll("{slug}", SAMPLE_PARENT.slug);
    const checked = yield* git.value
      .execute({
        operation: "FactorySettings.checkParentBranchPattern",
        cwd: process.cwd(),
        args: ["check-ref-format", "--branch", sample],
        allowNonZeroExit: true,
        timeoutMs: 10_000,
      })
      .pipe(
        Effect.map((result) => result.exitCode === 0),
        Effect.catchTags({
          GitCommandError: (cause) =>
            Effect.fail(new FactorySettingsStorageError({ operation: "set", projectId, cause })),
        }),
      );
    if (!checked) {
      return yield* new FactoryBranchPatternInvalidError({ projectId, pattern, sample });
    }
  });

  const verifyCommandOf = Effect.fn("FactorySettings.verifyCommandOf")(function* (
    projectId: ProjectId,
    saved: FactoryCommand | null,
    root: string | undefined,
  ) {
    if (saved !== null || Option.isNone(fileSystem) || Option.isNone(path)) return saved;
    const checkout =
      root ??
      (Option.isNone(projects)
        ? undefined
        : yield* projects.value.get(projectId).pipe(
            Effect.map((project) => Option.getOrUndefined(project)?.workspaceRoot),
            Effect.orElseSucceed(() => undefined),
          ));
    if (checkout === undefined) return null;
    return yield* resolveVerifyCommand(null, checkout).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem.value),
      Effect.provideService(Path.Path, path.value),
    );
  });

  const get: FactorySettings["Service"]["get"] = (projectId) =>
    store.get(projectId).pipe(
      Effect.map(Option.getOrElse(() => defaults)),
      Effect.catchTags({
        FactoryStoreError: (cause) =>
          Effect.fail(new FactorySettingsStorageError({ operation: "get", projectId, cause })),
      }),
    );

  return FactorySettings.of({
    get,
    savedVerify: Effect.fn("FactorySettings.savedVerify")(function* (projectId) {
      const { verifyCommand } = yield* get(projectId);
      const savedAt = yield* store.savedAt(projectId).pipe(
        Effect.catchTags({
          FactoryStoreError: (cause) =>
            Effect.fail(new FactorySettingsStorageError({ operation: "get", projectId, cause })),
        }),
      );
      return { verifyCommand, savedAt: Option.getOrUndefined(savedAt) };
    }),
    set: Effect.fn("FactorySettings.set")(function* (projectId, settings) {
      if (!pipelines.has(settings.pipelineId)) {
        return yield* new FactoryUnknownPipelineError({
          projectId,
          pipelineId: settings.pipelineId,
        });
      }
      const { codeReview, reviewers } = settings.pipeline;
      if (!codeReview && reviewers.length === 0) {
        return yield* new FactoryPipelineInvalidError({ projectId, reason: "no_review" });
      }
      if (new Set(reviewers.map(({ id }) => id)).size !== reviewers.length) {
        return yield* new FactoryPipelineInvalidError({ projectId, reason: "duplicate_reviewer" });
      }
      yield* checkParentBranchPattern(projectId, settings.branches.parentBranchPattern);
      const write = Effect.gen(function* () {
        const before = yield* store.get(projectId);
        const commandChanged = !sameCommand(
          Option.match(before, { onNone: () => null, onSome: (stored) => stored.mainCheckCommand }),
          settings.mainCheckCommand,
        );
        yield* store.set(projectId, settings);
        if (commandChanged) yield* store.clearMainCheck(projectId);
        return commandChanged;
      });
      const mainCheckCleared = yield* changes.transact(write).pipe(
        Effect.catchTags({
          FactoryStoreError: (cause) =>
            Effect.fail(new FactorySettingsStorageError({ operation: "set", projectId, cause })),
          SqlError: (cause) =>
            Effect.fail(new FactorySettingsStorageError({ operation: "set", projectId, cause })),
        }),
      );
      if (settings.pipeline.start === "automatic" || mainCheckCleared) {
        yield* signals.signal(projectId);
      }
    }),
    requireDeliverySettings: Effect.fn("FactorySettings.requireDeliverySettings")(
      function* (projectId, root) {
        const settings = yield* get(projectId);
        const verifyCommand = yield* verifyCommandOf(projectId, settings.verifyCommand, root);
        if (verifyCommand === null) {
          return yield* new FactoryVerifyCommandMissingError({ projectId });
        }
        return { ...settings, verifyCommand };
      },
    ),
    mainCheck: Effect.fn("FactorySettings.mainCheck")((projectId) =>
      store.getMainCheck(projectId).pipe(
        Effect.catchTags({
          FactoryStoreError: (cause) =>
            Effect.fail(
              new FactorySettingsStorageError({
                operation: "get main check",
                projectId,
                cause,
              }),
            ),
        }),
      ),
    ),
    recordMainCheck: Effect.fn("FactorySettings.recordMainCheck")((projectId, result) =>
      changes.transact(store.setMainCheck(projectId, result)).pipe(
        Effect.catchTags({
          FactoryStoreError: (cause) =>
            Effect.fail(
              new FactorySettingsStorageError({
                operation: "set main check",
                projectId,
                cause,
              }),
            ),
          SqlError: (cause) =>
            Effect.fail(
              new FactorySettingsStorageError({
                operation: "set main check",
                projectId,
                cause,
              }),
            ),
        }),
      ),
    ),
  });
});

/** The settings, with the change epoch their writes move and the start signals they give. */
export const layer = Layer.effect(FactorySettings, make).pipe(
  Layer.provideMerge(FactoryChanges.layer),
  Layer.provideMerge(FactoryStartSignals.layer),
);
