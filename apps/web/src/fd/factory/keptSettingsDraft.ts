import {
  type FactorySettingsDraft,
  factorySettingsDraftEdited,
  type FactorySettingsTarget,
} from "@t3tools/client-runtime/fd/factory";

// Memory only: an unsaved draft outlives closing Settings but not a reload.
const kept = new Map<string, FactorySettingsDraft>();

const keyOf = ({ environmentId, projectId }: FactorySettingsTarget) =>
  JSON.stringify([environmentId, projectId]);

export const clearFactorySettingsDraft = (target: FactorySettingsTarget): void => {
  kept.delete(keyOf(target));
};

/** Keeps an edited draft for the project; a draft equal to the server's settings clears it. */
export const keepFactorySettingsDraft = (
  target: FactorySettingsTarget,
  draft: FactorySettingsDraft,
): void => {
  if (factorySettingsDraftEdited(draft)) kept.set(keyOf(target), draft);
  else clearFactorySettingsDraft(target);
};

export const takeFactorySettingsDraft = (
  target: FactorySettingsTarget,
): FactorySettingsDraft | undefined => kept.get(keyOf(target));
