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
     * Submissions record nothing when refused: wrong caller (`not_reviewer`, `not_planner`), no run
     * awaiting (`*_not_active`), or after acceptance (`already_accepted`). `invalid_*` the agent
     * fixes and resubmits; `delivery_blocked` takes no more. `factory_deliver` refuses readers with
     * `forbidden` and refused starts with one code per reason.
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
      "unsupported_source",
    ]),
    message: Schema.String,
  },
) {}
