import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import type { AcpAdapterV2Flavor } from "@t3tools/provider-acp/server/adapter";
import * as Effect from "effect/Effect";
import type * as EffectAcpSchema from "effect-acp/compat";

// Devin CLI prints this when it cannot reach its cloud connectors, before any reply.
const CONNECTORS_WARNING =
  /^\s*Warning: Connected Connectors could not be loaded;[^\n]*?remain available\.\s*/u;
const EXECUTION_FAILED = "Error: Execution failed: ";
// Refusal lines are short; longer reply text is a normal reply and need not be kept.
const MAX_REFUSAL_TEXT_LENGTH = 16_384;
const EXECUTION_FAILED_LINE = /^Error: Execution failed: (\d{3}) ([^\n]*\S)\s*$/u;

/**
 * Devin CLI reports a refused model request (`Error: Execution failed: 400 …`) as reply text
 * and then ends its turn normally. A turn whose reply is only such lines is a provider failure.
 */
export function devinExecutionFailure(text: string) {
  const rest = text.replace(CONNECTORS_WARNING, "").trim();
  if (!rest.startsWith(EXECUTION_FAILED)) return undefined;
  let last: RegExpExecArray | null = null;
  for (const line of rest.split(/(?=Error: Execution failed: )/u)) {
    last = EXECUTION_FAILED_LINE.exec(line.trim());
    if (last === null) return undefined;
  }
  if (last === null) return undefined;
  const [, status, message] = last;
  return makeProviderFailure({
    message: `${status} ${message}`,
    code: status,
    class: "provider_error",
  });
}

const TURN_OUTPUT_UPDATES = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
]);

interface TurnOutput {
  text: string;
  /** Output other than reply text: reasoning, tool calls, plans or non-text content. */
  other: boolean;
}

/** Watches each root session's turn output so a turn of only refusal lines ends failed. */
export function withDevinExecutionFailures(flavor: AcpAdapterV2Flavor): AcpAdapterV2Flavor {
  const turns = new Map<string, TurnOutput>();
  const observe = (notification: EffectAcpSchema.SessionNotification) => {
    const turn = turns.get(notification.sessionId);
    const update = notification.update;
    if (turn === undefined || turn.other || !TURN_OUTPUT_UPDATES.has(update.sessionUpdate)) return;
    if (
      update.sessionUpdate === "agent_message_chunk" &&
      update.content.type === "text" &&
      turn.text.length + update.content.text.length <= MAX_REFUSAL_TEXT_LENGTH
    ) {
      turn.text += update.content.text;
    } else {
      turn.other = true;
    }
  };
  type WatchPromptOutcome = NonNullable<AcpAdapterV2Flavor["watchPromptOutcome"]>;
  const watchPromptOutcome: WatchPromptOutcome = Effect.fn(
    "DevinExecutionFailure.watchPromptOutcome",
  )(function* (sessionId: string, turnStart?: Parameters<WatchPromptOutcome>[1]) {
    // A steer continues the turn, so its earlier output still counts.
    if (turnStart === undefined || !turns.has(sessionId)) {
      turns.set(sessionId, { text: "", other: false });
    }
    const inner =
      flavor.watchPromptOutcome === undefined
        ? undefined
        : yield* flavor.watchPromptOutcome(sessionId, turnStart);
    return (result: EffectAcpSchema.PromptResponse, options?: { readonly retired?: boolean }) =>
      Effect.gen(function* () {
        const outcome = inner === undefined ? undefined : yield* inner(result, options);
        if (outcome !== undefined) return outcome;
        const turn = turns.get(sessionId);
        const failure =
          turn === undefined || turn.other ? undefined : devinExecutionFailure(turn.text);
        return failure === undefined
          ? undefined
          : { failure, threadDisposition: "reusable" as const };
      });
  });
  return {
    ...flavor,
    normalizeSessionUpdate: (notification) => {
      const normalized = flavor.normalizeSessionUpdate?.(notification) ?? notification;
      observe(normalized);
      return normalized;
    },
    watchPromptOutcome,
  };
}
