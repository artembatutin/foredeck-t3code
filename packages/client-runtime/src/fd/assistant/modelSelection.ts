import { isProviderAvailable, type ModelSelection, type ServerProvider } from "@t3tools/contracts";

type AssistantProvider = Pick<
  ServerProvider,
  "instanceId" | "enabled" | "installed" | "availability" | "status" | "auth" | "models"
>;

const canRun = (provider: AssistantProvider): boolean =>
  provider.enabled &&
  provider.installed &&
  isProviderAvailable(provider as ServerProvider) &&
  provider.auth.status !== "unauthenticated" &&
  (provider.status === "ready" || provider.status === "warning");

/**
 * The model a new assistant starts on, chosen as a new thread's is: the first of `preferred`
 * (this client's last pick, then the environment's default) whose provider can run, else the
 * default model of a provider that can. Null when no provider can run.
 */
export const resolveAssistantModelSelection = (input: {
  readonly providers: ReadonlyArray<AssistantProvider>;
  readonly preferred: ReadonlyArray<ModelSelection | null | undefined>;
}): ModelSelection | null => {
  const runnable = input.providers.filter(canRun);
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
