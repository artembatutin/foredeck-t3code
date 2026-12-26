import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import {
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";

type AssistantProvider = Pick<
  ServerProvider,
  "instanceId" | "enabled" | "installed" | "availability" | "status" | "auth" | "models"
>;

const canRun = (provider: AssistantProvider): boolean =>
  provider.installed &&
  isProviderAvailable(provider as ServerProvider) &&
  provider.auth.status !== "unauthenticated" &&
  (provider.status === "ready" || provider.status === "warning");

/**
 * The model a new assistant starts on, chosen as a new thread's is: the first of `preferred`
 * (this client's last pick, then the environment's default) whose provider can run, else the
 * default model of a provider that can. A provider its project turns off cannot. Null when no
 * provider can run.
 */
export const resolveAssistantModelSelection = (input: {
  readonly providers: ReadonlyArray<AssistantProvider>;
  readonly preferred: ReadonlyArray<ModelSelection | null | undefined>;
  /** The assistant's project: only providers it allows can run there. */
  readonly project?: {
    readonly projectId: ProjectId;
    readonly settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;
  };
}): ModelSelection | null => {
  const { project } = input;
  const runnable = input.providers.filter(
    (provider) =>
      (project === undefined
        ? provider.enabled
        : resolveProjectProviderInstanceEnabled(
            project.settings,
            project.projectId,
            provider.instanceId,
          )) && canRun(provider),
  );
  for (const selection of input.preferred) {
    if (selection && runnable.some((provider) => provider.instanceId === selection.instanceId)) {
      return selection;
    }
  }
  for (const status of ["ready", "warning"] as const) {
    for (const provider of runnable) {
      const model = (provider.models.find((entry) => entry.isDefault) ?? provider.models[0])?.slug;
      if (provider.status === status && model !== undefined) {
        return { instanceId: provider.instanceId, model };
      }
    }
  }
  return null;
};
