import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as WorkItemResultStore from "./persistence/WorkItemResultStore.ts";
import * as WorkLinkStore from "./persistence/WorkLinkStore.ts";
import * as WorkMigrations from "./persistence/WorkMigrations.ts";
import * as WorkProposalStore from "./persistence/WorkProposalStore.ts";
import * as WorkSourceStore from "./persistence/WorkSourceStore.ts";
import * as PullRequestClosing from "./pullRequestClosing.ts";
import * as CodeQualitySource from "./sources/code-quality/CodeQualitySource.ts";
import * as GitHubIssuesSource from "./sources/github/GitHubIssuesSource.ts";
import * as JiraSource from "./sources/jira/JiraSource.ts";
import * as MarkdownSource from "./sources/markdown/MarkdownSource.ts";
import * as SentrySource from "./sources/sentry/SentrySource.ts";
import * as WorkGitHubApi from "./sources/github/WorkGitHubApi.ts";
import { layerRegistry } from "./sources/WorkSourceAdapter.ts";
import * as WorkService from "./WorkService.ts";
import * as WorkSyncReactor from "./sync/WorkSyncReactor.ts";
import * as WorkThreads from "./WorkThreads.ts";

export type { WorkActor } from "./authority.ts";
export { toWorkError, WorkDomainError } from "./errors.ts";
export { canWriteMarkdownItem } from "./documents/taskDocument.ts";
export { WORK_BREAKDOWN_RULE, WORK_ITEM_SIZE_RULE } from "./model/itemSize.ts";
export { workBranchName, workBranchParts } from "./model/prompt.ts";
export { workItemNotes, workItemScopeFingerprint } from "./model/scope.ts";
export { actorFromSession, layerWsRpc, WS_METHOD_TAGS } from "./rpc/handlers.ts";
export * as WorkService from "./WorkService.ts";
export * as WorkSyncReactor from "./sync/WorkSyncReactor.ts";
export * as WorkThreads from "./WorkThreads.ts";
export { actorFromCaller } from "./mcp/actor.ts";
export { toolLayer as workToolLayer } from "./mcp/handlers.ts";
export { parseWorkItemReference, resolveWorkTarget } from "./mcp/target.ts";
export { WorkToolkit } from "./mcp/tools.ts";
export { WorkOwnedLabels } from "./WorkProposals.ts";
export { WorkGitHubApi } from "./sources/github/WorkGitHubApi.ts";

/**
 * Work persistence on the core-migrated SQL client. The `fd_work_migrations` ledger migrates
 * first, so no Work store is ever built against an older schema.
 */
export const layerPersistence = Layer.mergeAll(
  WorkSourceStore.layer,
  WorkLinkStore.layer,
  WorkItemResultStore.layer,
  WorkProposalStore.layer,
).pipe(Layer.provide(WorkMigrations.layer));

/**
 * Adds `Fixes <short ID>` to the description of a pull request made from a thread started on a
 * Sentry issue. Provide to Git over the persistence layer.
 */
export const layerPullRequestLines = PullRequestClosing.layer;

/**
 * The adapters this server ships. `WORK_MANAGEMENT_CAPABILITY` in the contracts advertises the
 * same kinds; `index.test.ts` keeps the two in step. The SonarQube backlog reads through the code
 * quality service in context where this is built, and is inert without one.
 */
export const layerAdapters = Layer.unwrap(
  Effect.all([
    MarkdownSource.make,
    GitHubIssuesSource.make(),
    JiraSource.make(),
    SentrySource.make(),
    CodeQualitySource.make,
  ]).pipe(Effect.map((adapters) => layerRegistry(adapters))),
);

/**
 * Work's GitHub client for the GitHub Issues source, over the server's source control host,
 * HTTP client and rate-limit pauses.
 */
export const layerGitHub = WorkGitHubApi.layer;

/**
 * The Work service and thread starts for transports; needs the persistence layer, project
 * stores, secrets, `layerGitHub` and the orchestration application (thread launches, settings).
 */
export const layerLive = WorkThreads.layer.pipe(
  Layer.provideMerge(WorkService.layer),
  Layer.provide(layerAdapters),
  Layer.provide(ProjectionStore.layer),
);

/**
 * Watchers, project retirement and thread lifecycle. The boot sweep and first reconcile run as the layer builds;
 * the refresh and project-event tails park until the server activates.
 */
export const workerLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const reactor = yield* WorkSyncReactor.WorkSyncReactor;
    yield* reactor.start;
  }),
).pipe(Layer.provide(WorkSyncReactor.layer), Layer.provide(ProjectionStore.layer));
