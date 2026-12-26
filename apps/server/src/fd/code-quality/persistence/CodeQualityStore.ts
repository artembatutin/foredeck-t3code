import { IsoDateTime, ProjectId } from "@t3tools/contracts/baseSchemas";
import { CodeQualityProposal } from "@t3tools/contracts/fd/code-quality";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

export class CodeQualityStoreError extends Schema.TaggedError<CodeQualityStoreError>()(
  "CodeQualityStoreError",
  { operation: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Code quality storage operation '${this.operation}' failed.`;
  }
}

/** A project's SonarQube connection as stored. The token lives in the secret store. */
export const StoredConnection = Schema.Struct({
  projectId: ProjectId,
  serverUrl: Schema.String,
  organization: Schema.NullOr(Schema.String),
  projectKey: Schema.String,
  gateBlocksDelivery: Schema.Boolean,
  updatedAt: IsoDateTime,
});
export type StoredConnection = typeof StoredConnection.Type;

const ConnectionRow = Schema.Struct({
  ...StoredConnection.fields,
  gateBlocksDelivery: Schema.BooleanFromBit,
});

/** The rule and file a backlog item id stands for. */
export const BacklogGroup = Schema.Struct({
  itemId: Schema.String,
  ruleKey: Schema.String,
  path: Schema.String,
});
export type BacklogGroup = typeof BacklogGroup.Type;

const ProposalRow = Schema.Struct({ issueKey: Schema.String, ...CodeQualityProposal.fields });

export class CodeQualityStore extends Context.Service<
  CodeQualityStore,
  {
    readonly get: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<StoredConnection>, CodeQualityStoreError>;
    readonly save: (
      input: Omit<StoredConnection, "updatedAt">,
    ) => Effect.Effect<StoredConnection, CodeQualityStoreError>;
    readonly remove: (projectId: ProjectId) => Effect.Effect<void, CodeQualityStoreError>;
    /** Every connection, so a caller can tell which projects share a server. */
    readonly list: () => Effect.Effect<ReadonlyArray<StoredConnection>, CodeQualityStoreError>;
    /** Records the proposal, replacing an earlier one for the issue. */
    readonly propose: (input: {
      readonly projectId: ProjectId;
      readonly issueKey: string;
      readonly reason: string;
      readonly proposedBy: string;
    }) => Effect.Effect<void, CodeQualityStoreError>;
    readonly proposals: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyMap<string, CodeQualityProposal>, CodeQualityStoreError>;
    readonly dropProposal: (
      projectId: ProjectId,
      issueKey: string,
    ) => Effect.Effect<void, CodeQualityStoreError>;
    /** Records which rule and file each backlog item id stands for; known ids are left as is. */
    readonly rememberGroups: (
      projectId: ProjectId,
      groups: ReadonlyArray<BacklogGroup>,
    ) => Effect.Effect<void, CodeQualityStoreError>;
    readonly group: (
      projectId: ProjectId,
      itemId: string,
    ) => Effect.Effect<Option.Option<BacklogGroup>, CodeQualityStoreError>;
  }
>()("t3/fd/code-quality/persistence/CodeQualityStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const now = Effect.map(DateTime.now, DateTime.formatIso);
  const failed =
    (operation: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.mapError(effect, (cause) => new CodeQualityStoreError({ operation, cause }));

  const selectConnection = SqlSchema.findOneOption({
    Request: ProjectId,
    Result: ConnectionRow,
    execute: (projectId) => sql`
      SELECT project_id AS "projectId", server_url AS "serverUrl", organization,
        project_key AS "projectKey", gate_blocks_delivery AS "gateBlocksDelivery",
        updated_at AS "updatedAt"
      FROM fd_code_quality_connections WHERE project_id = ${projectId}`,
  });
  const selectConnections = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ConnectionRow,
    execute: () => sql`
      SELECT project_id AS "projectId", server_url AS "serverUrl", organization,
        project_key AS "projectKey", gate_blocks_delivery AS "gateBlocksDelivery",
        updated_at AS "updatedAt"
      FROM fd_code_quality_connections ORDER BY project_id`,
  });
  const selectProposals = SqlSchema.findAll({
    Request: ProjectId,
    Result: ProposalRow,
    execute: (projectId) => sql`
      SELECT issue_key AS "issueKey", reason, proposed_by AS "proposedBy",
        proposed_at AS "proposedAt"
      FROM fd_code_quality_proposals WHERE project_id = ${projectId}`,
  });

  const selectGroup = SqlSchema.findOneOption({
    Request: Schema.Struct({ projectId: ProjectId, itemId: Schema.String }),
    Result: BacklogGroup,
    execute: ({ projectId, itemId }) => sql`
      SELECT item_id AS "itemId", rule_key AS "ruleKey", path
      FROM fd_code_quality_backlog_groups
      WHERE project_id = ${projectId} AND item_id = ${itemId}`,
  });

  return CodeQualityStore.of({
    get: Effect.fn("CodeQualityStore.get")((projectId) =>
      selectConnection(projectId).pipe(failed("get")),
    ),
    list: Effect.fn("CodeQualityStore.list")(() => selectConnections().pipe(failed("list"))),
    save: Effect.fn("CodeQualityStore.save")(function* (input) {
      const updatedAt = yield* now;
      yield* sql`
        INSERT INTO fd_code_quality_connections
          (project_id, server_url, organization, project_key, gate_blocks_delivery, updated_at)
        VALUES (${input.projectId}, ${input.serverUrl}, ${input.organization},
          ${input.projectKey}, ${input.gateBlocksDelivery ? 1 : 0}, ${updatedAt})
        ON CONFLICT (project_id) DO UPDATE SET
          server_url = excluded.server_url,
          organization = excluded.organization,
          project_key = excluded.project_key,
          gate_blocks_delivery = excluded.gate_blocks_delivery,
          updated_at = excluded.updated_at`.pipe(failed("save"));
      return { ...input, updatedAt };
    }),
    remove: Effect.fn("CodeQualityStore.remove")(function* (projectId) {
      yield* sql`DELETE FROM fd_code_quality_connections WHERE project_id = ${projectId}`.pipe(
        failed("remove"),
      );
      yield* sql`DELETE FROM fd_code_quality_proposals WHERE project_id = ${projectId}`.pipe(
        failed("remove"),
      );
    }),
    propose: Effect.fn("CodeQualityStore.propose")(function* (input) {
      const proposedAt = yield* now;
      yield* sql`
        INSERT INTO fd_code_quality_proposals
          (project_id, issue_key, reason, proposed_by, proposed_at)
        VALUES (${input.projectId}, ${input.issueKey}, ${input.reason}, ${input.proposedBy},
          ${proposedAt})
        ON CONFLICT (project_id, issue_key) DO UPDATE SET
          reason = excluded.reason,
          proposed_by = excluded.proposed_by,
          proposed_at = excluded.proposed_at`.pipe(failed("propose"));
    }),
    proposals: Effect.fn("CodeQualityStore.proposals")((projectId) =>
      selectProposals(projectId).pipe(
        failed("proposals"),
        Effect.map(
          (rows) => new Map(rows.map(({ issueKey, ...proposal }) => [issueKey, proposal] as const)),
        ),
      ),
    ),
    rememberGroups: Effect.fn("CodeQualityStore.rememberGroups")(function* (projectId, groups) {
      for (const group of groups) {
        yield* sql`
          INSERT INTO fd_code_quality_backlog_groups (project_id, item_id, rule_key, path)
          VALUES (${projectId}, ${group.itemId}, ${group.ruleKey}, ${group.path})
          ON CONFLICT (project_id, item_id) DO NOTHING`.pipe(failed("rememberGroups"));
      }
    }),
    group: Effect.fn("CodeQualityStore.group")((projectId, itemId) =>
      selectGroup({ projectId, itemId }).pipe(failed("group")),
    ),
    dropProposal: Effect.fn("CodeQualityStore.dropProposal")((projectId, issueKey) =>
      sql`DELETE FROM fd_code_quality_proposals
        WHERE project_id = ${projectId} AND issue_key = ${issueKey}`.pipe(
        failed("dropProposal"),
        Effect.asVoid,
      ),
    ),
  });
});

export const layer = Layer.effect(CodeQualityStore, make);
