import type { OrchestrationV2ProviderCapabilities } from "@t3tools/contracts/orchestrationV2";
import { AcpProviderCapabilities } from "@t3tools/provider-acp/server/adapter";
import * as Effect from "effect/Effect";

import { DEVIN_DRIVER_KIND, type DevinSettings } from "../devin/index.ts";
import {
  makeAcpRegistryAdapterDriver,
  type AcpRegistryAdapterDriverEnv,
} from "../../server/adapter.ts";
import {
  extractDevinSubagentUpdate,
  normalizeDevinSessionUpdate,
  normalizeDevinToolCall,
} from "../../server/devinAcp.ts";
import {
  devinModelSupportsImages,
  normalizeDevinCommands,
  prepareDevinWorkspacePrompt,
} from "./commands.ts";
import { devinCompaction } from "./compaction.ts";
import { prepareDevinEnvironment } from "./environment.ts";
import { devinPromptFailure } from "./failure.ts";
import { makeDevinUsage } from "./usage.ts";

const DevinProviderCapabilities = {
  ...AcpProviderCapabilities,
  subagents: {
    ...AcpProviderCapabilities.subagents,
    supportsSubagents: true,
    exposesSubagentThreadIds: true,
    emitsSubagentLifecycle: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;

export const DevinAdapterDriver = makeAcpRegistryAdapterDriver<DevinSettings>({
  driverKind: DEVIN_DRIVER_KIND,
  clientTerminals: true,
  normalizeCommands: normalizeDevinCommands,
  authenticateOnAuthRequired: false,
  prepareProcessEnvironment: prepareDevinEnvironment,
  flavor: (settings, environment) => {
    const usage = makeDevinUsage();
    return {
      capabilities: DevinProviderCapabilities,
      ...devinCompaction,
      promptFailure: devinPromptFailure,
      normalizeUsage: usage.normalizeUsage,
      registerExtensions: (context) =>
        devinCompaction.registerExtensions!(context).pipe(
          Effect.andThen(usage.registerExtensions(context)),
        ),
      supportsCompaction: true,
      requireAdvertisedCompaction: true,
      preparePrompt: prepareDevinWorkspacePrompt(settings, environment),
      modelSupportsImages: devinModelSupportsImages,
      commandPromptsAreVerbatim: true,
      deferFinalizeForBackgroundWork: true,
      clientCapabilitiesMeta: {
        "cognition.ai/subagentSupport": true,
        "cognition.ai/messageGrouping": true,
      },
      normalizeSessionUpdate: normalizeDevinSessionUpdate,
      normalizeToolCall: normalizeDevinToolCall,
      extractSubagentUpdate: extractDevinSubagentUpdate,
    };
  },
});
export type DevinAdapterDriverEnv = AcpRegistryAdapterDriverEnv;
