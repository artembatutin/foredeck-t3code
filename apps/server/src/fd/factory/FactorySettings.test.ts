import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";

import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as FactoryStartSignals from "./FactoryStartSignals.ts";
import * as Factory from "./index.ts";
import { FactoryStoreError } from "./persistence/errors.ts";
import * as FactorySettingsStore from "./persistence/FactorySettingsStore.ts";

const { FactorySettings } = Factory;

const live = FactorySettings.layer.pipe(
  Layer.provideMerge(Factory.layerPersistence),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const alpha = ProjectId.make("project-alpha");

const decodeSettings = Schema.decodeUnknownSync(FactoryProjectSettings);
const verifiable = decodeSettings({
  verifyCommand: { executable: "vp", args: ["test", "run"] },
  setupCommand: { executable: "vp", args: ["i"] },
  roles: { reviewer: { instanceId: "codex", model: "gpt-6-astra" } },
  limits: { maxFixRounds: 3, maxReviewRounds: 1, verifyTimeoutMinutes: 45 },
  blockingSeverities: ["high", "medium"],
  highRiskEffort: "high",
});
const withoutVerify = decodeSettings({ setupCommand: { executable: "vp", args: ["i"] } });

const settingsRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM fd_factory_settings
  `;
  return rows[0]?.count;
});

/** `live` with Git, which checks a parent branch pattern before it is saved. */
const withGit = live.pipe(
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fd-factory-settings-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(NodeCrypto.layer),
  Layer.provideMerge(NodeServices.layer),
);

describe("FactorySettings", () => {
  it.effect("saves the branch settings and refuses a pattern Git cannot take as a branch", () =>
    Effect.gen(function* () {
      const settings = yield* FactorySettings.FactorySettings;
      const branches = {
        topLevelStart: "checkout" as const,
        parentBranchPattern: "epic/{key}-{slug}",
        parentPullRequestDraft: true,
      };
      yield* settings.set(alpha, { ...verifiable, branches });
      assert.deepStrictEqual((yield* settings.get(alpha)).branches, branches);

      for (const parentBranchPattern of [
        "release/{key}..{slug}",
        "release/{key}.lock",
        "{key} x",
      ]) {
        const refused = yield* Effect.flip(
          settings.set(alpha, { ...verifiable, branches: { ...branches, parentBranchPattern } }),
        );
        assert.strictEqual(refused._tag, "FactoryBranchPatternInvalidError");
        assert.include(refused.message, `"${parentBranchPattern}" cannot name a Git branch`);
      }
      assert.deepStrictEqual((yield* settings.get(alpha)).branches, branches);
    }).pipe(Effect.provide(withGit)),
  );

  it.effect("returns the defaults without writing, then the stored settings", () =>
    Effect.gen(function* () {
      const settings = yield* FactorySettings.FactorySettings;
      assert.deepStrictEqual(yield* settings.get(alpha), {
        verifyCommand: null,
        setupCommand: null,
        mainCheckCommand: null,
        roles: { planner: null, author: null, reviewer: null },
        limits: {
          maxFixRounds: 2,
          maxReviewRounds: 2,
          maxFollowThroughRounds: 3,
          verifyTimeoutMinutes: 30,
          maxActiveDeliveries: null,
        },
        blockingSeverities: ["high"],
        highRiskEffort: "xhigh",
        pipelineId: "standard",
        pipeline: {
          start: "automatic",
          codeReview: true,
          planApproval: "owner",
          merge: "owner",
          reviewers: [],
        },
        branches: {
          topLevelStart: "default",
          parentBranchPattern: "release/{key}",
          parentPullRequestDraft: false,
        },
        cleanup: {
          deleteRemoteAfterMerge: true,
          deleteLocalAfterMerge: true,
          removeWorktree: true,
          onCancel: "keep_local",
          proposeAfterDays: null,
        },
        intake: "owner",
        repositoryMergeOrder: [],
      });
      assert.strictEqual(yield* settingsRows, 0);

      const store = yield* FactorySettingsStore.FactorySettingsStore;
      yield* store.set(alpha, verifiable);
      assert.deepStrictEqual(yield* settings.get(alpha), verifiable);
    }).pipe(Effect.provide(live)),
  );

  it.effect("replaces settings and refuses a pipeline this server does not ship", () =>
    Effect.gen(function* () {
      const settings = yield* FactorySettings.FactorySettings;
      yield* settings.set(alpha, withoutVerify);
      yield* settings.set(alpha, verifiable);
      assert.deepStrictEqual(yield* settings.get(alpha), verifiable);

      const error = yield* Effect.flip(
        settings.set(alpha, { ...withoutVerify, pipelineId: "custom" }),
      );
      assert.strictEqual(error._tag, "FactoryUnknownPipelineError");
      assert.include(error.message, "'custom'");
      assert.deepStrictEqual(yield* settings.get(alpha), verifiable);

      const reviewer = { id: "security", name: "Security", instructions: "Auth.", model: null };
      const refused = [
        {
          start: "owner" as const,
          codeReview: false,
          planApproval: "owner" as const,
          merge: "owner" as const,
          reviewers: [],
        },
        {
          start: "owner" as const,
          codeReview: true,
          planApproval: "owner" as const,
          merge: "owner" as const,
          reviewers: [reviewer, reviewer],
        },
      ];
      const reasons = [];
      for (const pipeline of refused) {
        const invalid = yield* Effect.flip(settings.set(alpha, { ...verifiable, pipeline }));
        reasons.push(
          invalid._tag === "FactoryPipelineInvalidError" ? invalid.reason : invalid._tag,
        );
      }
      assert.deepStrictEqual(reasons, ["no_review", "duplicate_reviewer"]);
      assert.deepStrictEqual(yield* settings.get(alpha), verifiable);
      const reviewersOnly = {
        ...verifiable,
        pipeline: {
          start: "automatic" as const,
          codeReview: false,
          planApproval: "automatic" as const,
          merge: "automatic" as const,
          reviewers: [reviewer],
        },
      };
      yield* settings.set(alpha, reviewersOnly);
      assert.deepStrictEqual(yield* settings.get(alpha), reviewersOnly);
    }).pipe(Effect.provide(live)),
  );

  it.effect("reads a row saved before the start choice as starting automatically", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const older = {
        verifyCommand: { executable: "vp", args: ["test", "run"] },
        pipeline: {
          codeReview: true,
          planApproval: "automatic",
          merge: "automatic",
          reviewers: [],
        },
      };
      yield* sql`
        INSERT INTO fd_factory_settings (project_id, settings_json, updated_at)
        VALUES (${alpha}, ${JSON.stringify(older)}, '2026-01-01T00:00:00.000Z')
      `;
      const settings = yield* FactorySettings.FactorySettings;
      assert.deepStrictEqual((yield* settings.get(alpha)).pipeline, {
        start: "automatic",
        codeReview: true,
        planApproval: "automatic",
        merge: "automatic",
        reviewers: [],
      });
      const stored = { ...older, pipeline: { ...older.pipeline, start: "owner" } };
      yield* sql`
        UPDATE fd_factory_settings SET settings_json = ${JSON.stringify(stored)}
        WHERE project_id = ${alpha}
      `;
      assert.strictEqual((yield* settings.get(alpha)).pipeline.start, "owner");
    }).pipe(Effect.provide(live)),
  );

  it.effect("keeps every role's options exactly through storage and an unrelated save", () =>
    Effect.gen(function* () {
      const settings = yield* FactorySettings.FactorySettings;
      const roles = {
        planner: {
          instanceId: "claudeAgent",
          model: "planner-model",
          options: [
            { id: "effort", value: "max" },
            { id: "fastMode", value: true },
          ],
        },
        author: {
          instanceId: "claudeAgent",
          model: "author-model",
          options: [{ id: "effort", value: "high" }],
        },
        // A value no model offers is the owner's to resolve; storage keeps it as it is.
        reviewer: {
          instanceId: "codex",
          model: "reviewer-model",
          options: [
            { id: "reasoningEffort", value: "high" },
            { id: "serviceTier", value: "priority" },
            { id: "gone", value: "kept" },
          ],
        },
      };
      const saved = decodeSettings({ roles });
      yield* settings.set(alpha, saved);
      assert.deepStrictEqual((yield* settings.get(alpha)).roles, saved.roles);

      const stored = yield* settings.get(alpha);
      const unrelated = { ...stored, limits: { ...stored.limits, maxFixRounds: 5 } };
      yield* settings.set(alpha, unrelated);
      const after = yield* settings.get(alpha);
      assert.deepStrictEqual(after.roles, saved.roles);
      assert.strictEqual(after.limits.maxFixRounds, 5);
    }).pipe(Effect.provide(live)),
  );

  it.effect("requires a verify command before a delivery", () =>
    Effect.gen(function* () {
      const settings = yield* FactorySettings.FactorySettings;
      const expectMissing = Effect.gen(function* () {
        const error = yield* Effect.flip(settings.requireDeliverySettings(alpha));
        assert.strictEqual(error._tag, "FactoryVerifyCommandMissingError");
        assert.match(error.message, /^Set a verify command/);
      });

      yield* expectMissing;
      yield* settings.set(alpha, withoutVerify);
      yield* expectMissing;

      yield* settings.set(alpha, verifiable);
      assert.deepStrictEqual(yield* settings.requireDeliverySettings(alpha), verifiable);
    }).pipe(Effect.provide(live)),
  );

  it.effect("forgets the last main check when the main check command changes", () =>
    Effect.gen(function* () {
      const settings = yield* FactorySettings.FactorySettings;
      const failed = {
        commit: "671cd83",
        passed: false,
        code: 1,
        timedOut: false,
        finishedAt: "2026-12-01T00:00:00.000Z",
        logPath: "/logs/main-check-1.log",
      };
      const withCommand = (executable: string, args: ReadonlyArray<string>) => ({
        ...verifiable,
        mainCheckCommand: { executable, args },
      });
      const failAfter = Effect.fn(function* (before: FactoryProjectSettings) {
        yield* settings.set(alpha, before);
        yield* settings.recordMainCheck(alpha, failed);
      });

      yield* failAfter(withCommand("vp", ["test"]));
      yield* settings.set(alpha, withCommand("vp", ["test"]));
      assert.deepStrictEqual(yield* settings.mainCheck(alpha), Option.some(failed));

      yield* settings.set(alpha, withCommand("vp", ["test", "run"]));
      assert.isTrue(Option.isNone(yield* settings.mainCheck(alpha)));

      yield* failAfter(withCommand("vp", ["test"]));
      yield* settings.set(alpha, withCommand("pnpm", ["test"]));
      assert.isTrue(Option.isNone(yield* settings.mainCheck(alpha)));

      yield* failAfter(withCommand("vp", ["test"]));
      yield* settings.set(alpha, verifiable);
      assert.isTrue(Option.isNone(yield* settings.mainCheck(alpha)));

      yield* failAfter(verifiable);
      yield* settings.set(alpha, withCommand("vp", ["test"]));
      assert.isTrue(Option.isNone(yield* settings.mainCheck(alpha)));
    }).pipe(Effect.provide(live)),
  );

  it.effect("signals the project when a changed main check command clears the hold", () =>
    Effect.gen(function* () {
      const settings = yield* FactorySettings.FactorySettings;
      const signals = yield* FactoryStartSignals.FactoryStartSignals;
      const attempts: Array<ProjectId> = [];
      yield* signals.install((projectId) => Effect.sync(() => attempts.push(projectId)));
      const byOwner = {
        ...verifiable,
        pipeline: { ...verifiable.pipeline, start: "owner" as const },
      };
      const withCommand = { ...byOwner, mainCheckCommand: { executable: "vp", args: ["test"] } };

      yield* settings.set(alpha, byOwner);
      yield* settings.set(alpha, byOwner);
      yield* signals.drain;
      assert.deepStrictEqual(attempts, []);

      yield* settings.set(alpha, withCommand);
      yield* signals.drain;
      assert.deepStrictEqual(attempts, [alpha]);
    }).pipe(Effect.scoped, Effect.provide(live)),
  );

  it.effect("reports store failures without the cause's text", () => {
    const secret = "disk I/O error at /private/secret-path";
    const failing = Layer.succeed(
      FactorySettingsStore.FactorySettingsStore,
      FactorySettingsStore.FactorySettingsStore.of({
        get: () =>
          Effect.fail(
            new FactoryStoreError({ operation: "settings.get", cause: new Error(secret) }),
          ),
        savedAt: () =>
          Effect.fail(
            new FactoryStoreError({ operation: "settings.get", cause: new Error(secret) }),
          ),
        set: () =>
          Effect.fail(
            new FactoryStoreError({ operation: "settings.set", cause: new Error(secret) }),
          ),
        getMainCheck: () =>
          Effect.fail(
            new FactoryStoreError({ operation: "mainCheck.get", cause: new Error(secret) }),
          ),
        setMainCheck: () =>
          Effect.fail(
            new FactoryStoreError({ operation: "mainCheck.set", cause: new Error(secret) }),
          ),
        clearMainCheck: () =>
          Effect.fail(
            new FactoryStoreError({ operation: "mainCheck.clear", cause: new Error(secret) }),
          ),
      }),
    );
    return Effect.gen(function* () {
      const settings = yield* FactorySettings.FactorySettings;
      const failures = [
        yield* Effect.flip(settings.get(alpha)),
        yield* Effect.flip(settings.requireDeliverySettings(alpha)),
        yield* Effect.flip(settings.set(alpha, verifiable)),
        yield* Effect.flip(settings.mainCheck(alpha)),
        yield* Effect.flip(
          settings.recordMainCheck(alpha, {
            commit: "abc",
            passed: true,
            code: 0,
            timedOut: false,
            finishedAt: "2026-12-01T00:00:00.000Z",
            logPath: "/logs/main-check-1.log",
          }),
        ),
      ];
      for (const error of failures) {
        assert.strictEqual(error._tag, "FactorySettingsStorageError");
        assert.include(error.message, alpha);
        assert.notInclude(error.message, secret);
      }
      assert.deepStrictEqual(
        failures.map((error) =>
          error._tag === "FactorySettingsStorageError" ? error.operation : null,
        ),
        ["get", "get", "set", "get main check", "set main check"],
      );
    }).pipe(
      Effect.provide(
        FactorySettings.layer.pipe(
          Layer.provide(failing),
          Layer.provide(SqlitePersistence.layerMemory),
        ),
      ),
    );
  });
});
