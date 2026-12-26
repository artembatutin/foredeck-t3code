import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import { createEnvironmentRpcCommand } from "../../state/runtime.ts";

/** The assistant's reads and guarded commands, bound to one client's connection runtime. */
export function createAssistantCommands<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    readOverview: createEnvironmentRpcCommand(runtime, {
      label: "assistant:overview",
      tag: WS_METHODS.assistantOverview,
    }),
    readArchivedThreads: createEnvironmentRpcCommand(runtime, {
      label: "assistant:archived-threads",
      tag: ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
    }),
    controlAssignment: createEnvironmentRpcCommand(runtime, {
      label: "assistant:control",
      tag: WS_METHODS.assistantControl,
    }),
    readSpeech: createEnvironmentRpcCommand(runtime, {
      label: "assistant:speech",
      tag: WS_METHODS.assistantSpeech,
    }),
    readReview: createEnvironmentRpcCommand(runtime, {
      label: "assistant:review",
      tag: WS_METHODS.assistantReviewGet,
    }),
    reviseReview: createEnvironmentRpcCommand(runtime, {
      label: "assistant:review-revise",
      tag: WS_METHODS.assistantReviewRevise,
    }),
    startReview: createEnvironmentRpcCommand(runtime, {
      label: "assistant:review-start",
      tag: WS_METHODS.assistantReviewStart,
    }),
  };
}
