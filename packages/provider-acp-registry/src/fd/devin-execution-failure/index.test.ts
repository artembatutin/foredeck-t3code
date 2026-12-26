import { describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { AcpProviderCapabilities } from "@t3tools/provider-acp/server/adapter";
import * as Effect from "effect/Effect";
import type * as EffectAcpSchema from "effect-acp/compat";

import { devinExecutionFailure, withDevinExecutionFailures } from "./index.ts";

const WARNING =
  "Warning: Connected Connectors could not be loaded; existing local and self-hosted MCP servers remain available.";
const REFUSAL =
  "Error: Execution failed: 400 no model endpoints available given user constraints (Request ID: 4f1c2a9e-7d3b)";

describe("devinExecutionFailure", () => {
  it("reads a lone refusal line as a provider error carrying its status", () => {
    expect(devinExecutionFailure(REFUSAL)).toMatchObject({
      class: "provider_error",
      code: "400",
      message:
        "400 no model endpoints available given user constraints (Request ID: 4f1c2a9e-7d3b)",
    });
  });

  it("ignores the leading connectors warning, joined or on its own line", () => {
    for (const text of [`${WARNING}${REFUSAL}`, `${WARNING}\n${REFUSAL}\n`]) {
      expect(devinExecutionFailure(text)).toMatchObject({ class: "provider_error", code: "400" });
    }
  });

  it("accepts several refusal lines and reports the last", () => {
    const failure = devinExecutionFailure(
      `${REFUSAL}\nError: Execution failed: 503 upstream unavailable`,
    );
    expect(failure).toMatchObject({ code: "503", message: "503 upstream unavailable" });
  });

  it("keeps replies that only quote the phrase, and empty or warning-only output", () => {
    for (const text of [
      `The CLI printed "${REFUSAL}" earlier, so I switched models.`,
      `${REFUSAL}\nI'll retry with another model.`,
      WARNING,
      "Error: Execution failed: timeout",
      "",
    ]) {
      expect(devinExecutionFailure(text)).toBeUndefined();
    }
  });
});

const flavor = {
  driver: ProviderDriverKind.make("devin"),
  capabilities: AcpProviderCapabilities,
  makeRuntime: () => Effect.die("The watch never starts a runtime."),
};

const textChunk = (text: string): EffectAcpSchema.SessionNotification => ({
  sessionId: "session",
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
});

const runTurn = (updates: ReadonlyArray<EffectAcpSchema.SessionNotification>) =>
  Effect.gen(function* () {
    const watched = withDevinExecutionFailures(flavor);
    const check = yield* watched.watchPromptOutcome!("session");
    for (const update of updates) watched.normalizeSessionUpdate!(update);
    return yield* check({ stopReason: "end_turn" });
  });

describe("withDevinExecutionFailures", () => {
  it.effect("fails a turn whose only output is the warning and refusal lines", () =>
    Effect.gen(function* () {
      expect(yield* runTurn([textChunk(WARNING), textChunk(REFUSAL)])).toMatchObject({
        failure: { class: "provider_error", code: "400" },
        threadDisposition: "reusable",
      });
      expect(yield* runTurn([textChunk(REFUSAL)])).toMatchObject({
        failure: { class: "provider_error", code: "400" },
      });
    }),
  );

  it.effect("keeps a turn with a tool call, reasoning, a quoting reply, or no output", () =>
    Effect.gen(function* () {
      const toolCall: EffectAcpSchema.SessionNotification = {
        sessionId: "session",
        update: { sessionUpdate: "tool_call", toolCallId: "call-1", title: "Read file" },
      };
      const thought: EffectAcpSchema.SessionNotification = {
        sessionId: "session",
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "Checking the model." },
        },
      };
      expect(yield* runTurn([toolCall, textChunk(REFUSAL)])).toBeUndefined();
      expect(yield* runTurn([thought, textChunk(REFUSAL)])).toBeUndefined();
      expect(
        yield* runTurn([textChunk(`Seen: ${REFUSAL}. Using another model now.`)]),
      ).toBeUndefined();
      expect(yield* runTurn([])).toBeUndefined();
    }),
  );

  it.effect("ignores output from other sessions and starts each turn afresh", () =>
    Effect.gen(function* () {
      const watched = withDevinExecutionFailures(flavor);
      const first = yield* watched.watchPromptOutcome!("session");
      watched.normalizeSessionUpdate!(textChunk(REFUSAL));
      watched.normalizeSessionUpdate!({ ...textChunk("subagent reply"), sessionId: "child" });
      expect(yield* first({ stopReason: "end_turn" })).toMatchObject({
        failure: { code: "400" },
      });
      const second = yield* watched.watchPromptOutcome!("session");
      watched.normalizeSessionUpdate!(textChunk("All done."));
      expect(yield* second({ stopReason: "end_turn" })).toBeUndefined();
    }),
  );
});
