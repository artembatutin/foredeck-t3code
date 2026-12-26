import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type ServerSettings,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts/settings";

type ProviderGatingSettings = Pick<
  ServerSettings,
  "providerInstances" | "projectSettingsOverrides"
>;

/** Whether a project may run `selection`: its provider is on for the project. */
export const projectAllowsSelection = (
  settings: ProviderGatingSettings,
  projectId: ProjectId,
  selection: ModelSelection,
): boolean => resolveProjectProviderInstanceEnabled(settings, projectId, selection.instanceId);

/**
 * The first candidate whose provider the project allows. Fallbacks such as the machine default or
 * a caller's own model can name a provider the project keeps out; those are skipped, never run.
 */
export const firstProjectSelection = (
  settings: ProviderGatingSettings,
  projectId: ProjectId,
  ...candidates: ReadonlyArray<ModelSelection | null | undefined>
): ModelSelection | undefined =>
  candidates.find(
    (candidate): candidate is ModelSelection =>
      candidate != null && projectAllowsSelection(settings, projectId, candidate),
  );
