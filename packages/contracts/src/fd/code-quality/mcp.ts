import * as Schema from "effect/Schema";

import { CodeQualityErrorReason } from "./schemas.ts";

/**
 * How a `code_quality_*` MCP tool reports a failure. Refusals the MCP access layer raises before
 * a handler runs stay `OrchestratorMcpFailure`. Messages are fixed text plus at most a bounded
 * SonarQube message.
 */
export class CodeQualityMcpFailure extends Schema.TaggedError<CodeQualityMcpFailure>()(
  "CodeQualityMcpFailure",
  { code: CodeQualityErrorReason, message: Schema.String },
) {}
