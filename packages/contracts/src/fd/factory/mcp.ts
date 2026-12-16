import * as Schema from "effect/Schema";

/**
 * How a `factory_*` MCP tool reports a Factory failure. Refusals the MCP access layer raises
 * before a handler runs (a client outside a thread, a thread without a live run) stay
 * `OrchestratorMcpFailure`. Messages are Factory's fixed text and the bounded problems an agent
 * can correct, never a storage cause.
 */
export class FactoryMcpFailure extends Schema.TaggedError<FactoryMcpFailure>()(
  "FactoryMcpFailure",
  {
    /**
     * Refusals record or send nothing: a caller in the wrong role or stage (`not_*`, `*_not_active`,
     * `already_accepted`, `forbidden`), an input to correct (`invalid_*`), a delivery that blocked
     * on it, a target it cannot find or ask, a spent `factory_ask` allowance, a refused start
     * (one code per reason), or a control its status refuses (`not_allowed_now`).
     */
    code: Schema.Literals([
      "not_reviewer",
      "review_not_active",
      "not_planner",
      "plan_not_active",
      "already_accepted",
      "invalid_review",
      "invalid_plan",
      "delivery_blocked",
      "invalid_request",
      "not_found",
      "unavailable",
      "forbidden",
      "not_configured",
      "delivery_active",
      "project_missing",
      "no_base_commit",
      "no_free_branch",
      "no_remote",
      "unsupported_source",
      "several_repositories",
      "not_repository",
      "not_asker",
      "no_target",
      "target_busy",
      "questions_exhausted",
      "not_allowed_now",
      "not_author",
      "done_not_offered",
      "done_not_active",
      "branch_changed",
      "ask_not_active",
    ]),
    message: Schema.String,
  },
) {}
