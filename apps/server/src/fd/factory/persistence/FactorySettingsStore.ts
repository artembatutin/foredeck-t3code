import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { FactoryMainCheckResult, FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { FactoryStoreError } from "./errors.ts";

const SettingsJson = Schema.fromJsonString(FactoryProjectSettings);
/**
 * A main check as stored: the result clients see, with its log's path on this server and, while
 * main fails, the Work item Factory wrote to fix it. In a project of several repositories,
 * `commit` is the workspace's identity and `repositories` each one's commit, named from the
 * project folder (empty for the project folder's own); absent for a project of one.
 */
export const StoredMainCheck = Schema.Struct({
  ...FactoryMainCheckResult.fields,
  logPath: Schema.String,
  fixItem: Schema.optionalKey(WorkItemRef),
  /** The last commit a check passed on, kept through failures; only in a project of one. */
  lastPassedCommit: Schema.optionalKey(Schema.String),
  repositories: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, commit: Schema.String })),
  ),
});
export type StoredMainCheck = typeof StoredMainCheck.Type;
const MainCheckJson = Schema.fromJsonString(StoredMainCheck);

/**
 * A project's Factory settings, one row per project. Keys a row lacks decode to their defaults,
 * so settings saved by an older server keep loading.
 */
export class FactorySettingsStore extends Context.Service<
  FactorySettingsStore,
  {
    /** None until the project's settings are first set. */
    readonly get: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<FactoryProjectSettings>, FactoryStoreError>;
    /** When the project's settings were last saved; none until they are first set. */
    readonly savedAt: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<string>, FactoryStoreError>;
    /** Replaces the project's settings. */
    readonly set: (
      projectId: ProjectId,
      settings: FactoryProjectSettings,
    ) => Effect.Effect<void, FactoryStoreError>;
    /** The project's last main check; none before its first. */
    readonly getMainCheck: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<StoredMainCheck>, FactoryStoreError>;
    /** Replaces the project's last main check. */
    readonly setMainCheck: (
      projectId: ProjectId,
      result: StoredMainCheck,
    ) => Effect.Effect<void, FactoryStoreError>;
    /** Forgets the project's last main check. */
    readonly clearMainCheck: (projectId: ProjectId) => Effect.Effect<void, FactoryStoreError>;
  }
>()("t3/fd/factory/persistence/FactorySettingsStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const selectSettings = SqlSchema.findOneOption({
    Request: ProjectId,
    Result: Schema.Struct({ settings: SettingsJson }),
    execute: (projectId) => sql`
      SELECT settings_json AS settings FROM fd_factory_settings WHERE project_id = ${projectId}
    `,
  });

  const selectSavedAt = SqlSchema.findOneOption({
    Request: ProjectId,
    Result: Schema.Struct({ savedAt: Schema.String }),
    execute: (projectId) => sql`
      SELECT updated_at AS "savedAt" FROM fd_factory_settings WHERE project_id = ${projectId}
    `,
  });

  const upsertSettings = SqlSchema.void({
    Request: Schema.Struct({
      projectId: ProjectId,
      settings: SettingsJson,
      updatedAt: Schema.String,
    }),
    execute: ({ projectId, settings, updatedAt }) => sql`
      INSERT INTO fd_factory_settings (project_id, settings_json, updated_at)
      VALUES (${projectId}, ${settings}, ${updatedAt})
      ON CONFLICT (project_id) DO UPDATE SET
        settings_json = excluded.settings_json,
        updated_at = excluded.updated_at
    `,
  });

  const selectMainCheck = SqlSchema.findOneOption({
    Request: ProjectId,
    Result: Schema.Struct({ result: MainCheckJson }),
    execute: (projectId) => sql`
      SELECT result_json AS result FROM fd_factory_main_checks WHERE project_id = ${projectId}
    `,
  });

  const upsertMainCheck = SqlSchema.void({
    Request: Schema.Struct({
      projectId: ProjectId,
      result: MainCheckJson,
      updatedAt: Schema.String,
    }),
    execute: ({ projectId, result, updatedAt }) => sql`
      INSERT INTO fd_factory_main_checks (project_id, result_json, updated_at)
      VALUES (${projectId}, ${result}, ${updatedAt})
      ON CONFLICT (project_id) DO UPDATE SET
        result_json = excluded.result_json,
        updated_at = excluded.updated_at
    `,
  });

  const deleteMainCheck = SqlSchema.void({
    Request: ProjectId,
    execute: (projectId) => sql`
      DELETE FROM fd_factory_main_checks WHERE project_id = ${projectId}
    `,
  });

  return FactorySettingsStore.of({
    get: Effect.fn("FactorySettingsStore.get")((projectId) =>
      selectSettings(projectId).pipe(
        Effect.map(Option.map((row) => row.settings)),
        Effect.catchTags(FactoryStoreError.catchStorage("settings.get")),
      ),
    ),
    savedAt: Effect.fn("FactorySettingsStore.savedAt")((projectId) =>
      selectSavedAt(projectId).pipe(
        Effect.map(Option.map((row) => row.savedAt)),
        Effect.catchTags(FactoryStoreError.catchStorage("settings.savedAt")),
      ),
    ),
    set: Effect.fn("FactorySettingsStore.set")(
      function* (projectId, settings) {
        const updatedAt = DateTime.formatIso(yield* DateTime.now);
        yield* upsertSettings({ projectId, settings, updatedAt });
      },
      Effect.catchTags(FactoryStoreError.catchStorage("settings.set")),
    ),
    getMainCheck: Effect.fn("FactorySettingsStore.getMainCheck")((projectId) =>
      selectMainCheck(projectId).pipe(
        Effect.map(Option.map((row) => row.result)),
        Effect.catchTags(FactoryStoreError.catchStorage("mainCheck.get")),
      ),
    ),
    setMainCheck: Effect.fn("FactorySettingsStore.setMainCheck")(
      function* (projectId, result) {
        const updatedAt = DateTime.formatIso(yield* DateTime.now);
        yield* upsertMainCheck({ projectId, result, updatedAt });
      },
      Effect.catchTags(FactoryStoreError.catchStorage("mainCheck.set")),
    ),
    clearMainCheck: Effect.fn("FactorySettingsStore.clearMainCheck")((projectId) =>
      deleteMainCheck(projectId).pipe(
        Effect.catchTags(FactoryStoreError.catchStorage("mainCheck.clear")),
      ),
    ),
  });
});

export const layer = Layer.effect(FactorySettingsStore, make);
