import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";

import { ProviderModelPicker } from "../../components/chat/ProviderModelPicker";
import { TraitsPicker } from "../../components/chat/TraitsPicker";
import { Button } from "../../components/ui/button";
import { resolveDefaultModelSettingsPresentation } from "../../components/settings/ProjectDefaultsSettings.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../../components/settings/settingsLayout";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useProject } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";

/** The project's provider instances on one environment, with the models each offers. */
function useProjectModels(environmentId: EnvironmentId, projectId: ProjectId) {
  const resolve = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const project = useProject({ environmentId, projectId });
  const entries = providerInstanceEntriesFor(providers, settings, projectId);
  const saved = resolveProjectSettings(settings, projectId, project).settings.defaultModelSelection;
  const savedDefault =
    saved !== null && resolveProjectProviderInstanceEnabled(settings, projectId, saved.instanceId)
      ? saved
      : null;
  const newThreadDefault = resolveDefaultModelSettingsPresentation(
    {
      entries,
      providers,
      settings: {
        ...settings,
        defaultModelSelection: saved,
      },
      projectId,
    },
    resolve,
  ).selection;
  return { settings, providers, entries, savedDefault, newThreadDefault };
}

/**
 * The default model someone chose for a project on one environment, or null. The server runs agents
 * of its own on nothing else: the model a new thread falls back to is no default there.
 */
export function useProjectDefaultModel(
  environmentId: EnvironmentId,
  projectId: ProjectId,
): ModelSelection | null {
  return useProjectModels(environmentId, projectId).savedDefault;
}

/**
 * The model picker of the fork's own settings and dialogs: the composer's picker, then the
 * model's options such as effort. `null` stands for the default, which the trigger names; the row
 * holding the picker offers the way back to it.
 */
export function SettingsModelPicker({
  environmentId,
  projectId,
  value,
  inherited,
  defaultLabel,
  ariaLabel,
  disabled = false,
  excluded,
  getModelDisabledReason,
  onChange,
  onOptionsChange = onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly value: ModelSelection | null;
  /** The model the default stands for, null for none; absent, it is the project's default model. */
  readonly inherited?: ModelSelection | null | undefined;
  /** Names the default beside its model; absent, nothing is chosen until the user picks. */
  readonly defaultLabel?: string;
  readonly ariaLabel: string;
  readonly disabled?: boolean;
  /** A model that cannot be picked here, and why. */
  readonly excluded?:
    | { readonly instanceId: string; readonly model: string; readonly reason: string }
    | undefined;
  readonly getModelDisabledReason?: (
    instanceId: ProviderInstanceId,
    model: string,
  ) => string | null;
  readonly onChange: (value: ModelSelection) => void;
  /** An option of the chosen model changed; absent, `onChange` receives that too. */
  readonly onOptionsChange?: (value: ModelSelection) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { settings, providers, entries, savedDefault, newThreadDefault } = useProjectModels(
    environmentId,
    projectId,
  );
  const standsFor = inherited === undefined ? savedDefault : inherited;
  const shown = value ?? standsFor ?? newThreadDefault;
  if (shown === null) {
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-muted-foreground text-sm">
          <T>No providers available</T>
        </span>
        <Button
          variant="outline"
          size="xs"
          onClick={() => void navigate({ to: "/settings/providers", search: { environmentId } })}
        >
          {gt`Open provider settings`}
        </Button>
      </div>
    );
  }
  const entry = entries.find((candidate) => candidate.instanceId === shown.instanceId);
  const modelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    shown.instanceId,
    shown.model,
  );
  const shownModel = modelOptions
    .get(shown.instanceId)
    ?.find((candidate) => candidate.slug === shown.model);
  const unset =
    defaultLabel === undefined || (standsFor === null && inherited === undefined)
      ? gt`Choose a model`
      : standsFor === null
        ? defaultLabel
        : `${defaultLabel} · ${shownModel?.shortName ?? shownModel?.name ?? shown.model}`;
  const offered =
    entry !== undefined &&
    entry.enabled &&
    entry.isAvailable &&
    shownModel !== undefined &&
    shownModel.isUnavailable !== true;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1 @min-[32rem]/settings-row:items-end">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <ProviderModelPicker
          environmentId={environmentId}
          activeInstanceId={shown.instanceId}
          model={shown.model}
          lockedProvider={null}
          instanceEntries={entries}
          modelOptionsByInstance={modelOptions}
          disabled={disabled}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          triggerAriaLabel={value === null ? `${ariaLabel}: ${unset}` : ariaLabel}
          {...(value === null ? { triggerLabel: unset } : {})}
          getModelDisabledReason={(instanceId, model) =>
            excluded?.instanceId === instanceId && excluded.model === model
              ? excluded.reason
              : (getModelDisabledReason?.(instanceId, model) ?? null)
          }
          onOpenProviderSetup={(instanceId) =>
            void navigate({ to: "/settings/providers", search: { environmentId, instanceId } })
          }
          onInstanceModelChange={(instanceId, model) =>
            onChange(pickModelSelection(value, instanceId, model))
          }
        />
        {value !== null && offered ? (
          <TraitsPicker
            provider={entry.driverKind}
            models={entry.models}
            model={value.model}
            modelOptions={value.options ?? []}
            disabled={disabled}
            allowPromptInjectedEffort={false}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            onModelOptionsChange={(options) =>
              onOptionsChange(createModelSelection(value.instanceId, value.model, options))
            }
          />
        ) : null}
      </div>
      {value !== null && providers.length > 0 && !offered ? (
        <span className="text-warning-foreground text-xs">
          {gt`This environment no longer offers that model; it stays saved until you change it.`}
        </span>
      ) : null}
    </div>
  );
}
