import * as Layer from "effect/Layer";

import * as CodeQualityService from "./CodeQualityService.ts";
import * as CodeQualityMigrations from "./persistence/CodeQualityMigrations.ts";
import * as CodeQualityStore from "./persistence/CodeQualityStore.ts";

export type {
  CodeQualityBacklog,
  CodeQualityBacklogIssue,
  CodeQualityBacklogPage,
} from "./backlog.ts";
export type { CodeQualityDomainError } from "./errors.ts";
export { layerChecks, layerReviewEvidence } from "./checkSource.ts";
export * as CodeQualityService from "./CodeQualityService.ts";
export { toolLayer as codeQualityToolLayer } from "./mcp/handlers.ts";
export { CodeQualityToolkit } from "./mcp/tools.ts";
export { layerWsRpc, WS_METHOD_TAGS } from "./rpc/handlers.ts";

/** The store on the core-migrated SQL client; its own ledger migrates first. */
const layerPersistence = CodeQualityStore.layer.pipe(Layer.provide(CodeQualityMigrations.layer));

/**
 * The service for transports; needs the SQL client, secrets, the project store, an HTTP client
 * and the filesystem.
 */
export const layerLive = CodeQualityService.layer.pipe(Layer.provide(layerPersistence));
