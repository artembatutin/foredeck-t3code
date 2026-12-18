import type { ModelSelection } from "@t3tools/contracts";
import type {
  AgentReviewSeverity,
  AgentReviewSettings as AgentReviewSettingsValue,
} from "@t3tools/contracts/fd/agent-review";
import {
  AGENT_REVIEW_CHECK_COMMANDS_MAX_LENGTH,
  AGENT_REVIEW_INSTRUCTIONS_MAX_LENGTH,
} from "@t3tools/contracts/fd/agent-review";
import { pickModelSelection } from "@t3tools/shared/model";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { resolveDefaultModelSettingsPresentation } from "~/components/settings/ProjectDefaultsSettings.logic";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import {
  useOptionalSettingsScope,
  useSettingsScope,
} from "~/components/settings/SettingsScopeContext";
import { useScopedModelDisabledReason } from "~/components/settings/useScopedModelAvailability";
import {
  useScopedSettings,
  useScopedSettingsWriteAllowed,
  useUpdateScopedSettings,
} from "~/components/settings/useScopedSettings";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Textarea } from "~/components/ui/textarea";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { useEnvironmentProviders } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";

import { SEVERITIES, useSeverityLabel } from "../pull-request-review";

const AGENT_REVIEW_MANAGED_PATHS = ["agentReview"] as const;

/** One project's Agent review settings; the checkouts of a project must agree to edit them. */
export function AgentReviewSettings() {
  const scope = useOptionalSettingsScope();
  if (scope === null) return null;
  const kind = scope.scope.kind;
  return (kind === "project" || kind === "checkout") &&
    !scope.scope.members.every((member) => member.isScratch) ? (
    <AgentReviewSection />
  ) : null;
}

const sameSettings = (a: AgentReviewSettingsValue, b: AgentReviewSettingsValue) =>
  JSON.stringify(a) === JSON.stringify(b);

/** What a save stores: the text fields lose their leading and trailing whitespace. */
const stored = (draft: AgentReviewSettingsValue): AgentReviewSettingsValue => ({
  ...draft,
  instructions: draft.instructions.trim(),
  checkCommands: draft.checkCommands.trim(),
});

function AgentReviewSection() {
  const gt = useGT();
  const shown = useScopedSettings((settings) => settings.agentReview);
  const { targets } = useSettingsScope();
  const shared = targets.every((target) =>
    sameSettings(target.settings.agentReview, targets[0]!.settings.agentReview),
  );
  const writable = useScopedSettingsWriteAllowed() && shared;
  // Saved settings reset the form, so a save or another client's change shows what is stored.
  return (
    <SettingsSection id="agent-review" title={gt`Agent review`}>
      <AgentReviewForm
        key={JSON.stringify(shown)}
        saved={shown}
        writable={writable}
        shared={shared}
      />
    </SettingsSection>
  );
}

function AgentReviewForm({
  saved,
  writable,
  shared,
}: {
  readonly saved: AgentReviewSettingsValue;
  readonly writable: boolean;
  readonly shared: boolean;
}) {
  const gt = useGT();
  const update = useUpdateScopedSettings();
  const severityLabel = useSeverityLabel();
  const [draft, setDraft] = useState(saved);
  const edited = !sameSettings(stored(draft), stored(saved));
  const tooLong =
    draft.instructions.length > AGENT_REVIEW_INSTRUCTIONS_MAX_LENGTH ||
    draft.checkCommands.length > AGENT_REVIEW_CHECK_COMMANDS_MAX_LENGTH;

  const toggleSeverity = (severity: AgentReviewSeverity, on: boolean) =>
    setDraft({
      ...draft,
      blockingSeverities: SEVERITIES.filter((each) =>
        each === severity ? on : draft.blockingSeverities.includes(each),
      ),
    });
  const save = () => update({ agentReview: stored(draft) });

  return (
    <SettingsRow
      serverScoped
      managedPaths={AGENT_REVIEW_MANAGED_PATHS}
      title={gt`Agent review`}
      description={gt`Review with agent uses these for this project's pull requests.`}
      status={
        shared
          ? undefined
          : gt`These checkouts keep different Agent review settings. Pick one checkout to edit them.`
      }
    >
      <div className="mt-3 flex flex-col gap-3 pb-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground text-xs">
            <T>Model</T>
          </span>
          <ReviewModelPicker
            value={draft.modelSelection}
            disabled={!writable}
            onChange={(modelSelection) => setDraft({ ...draft, modelSelection })}
          />
        </div>
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground text-xs">
            <T>Review instructions</T>
          </span>
          <Textarea
            rows={3}
            value={draft.instructions}
            disabled={!writable}
            aria-label={gt`Review instructions`}
            placeholder={gt`What reviewers of this project look for`}
            onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground text-xs">
            <T>Check commands, one per line</T>
          </span>
          <Textarea
            rows={3}
            value={draft.checkCommands}
            disabled={!writable}
            aria-label={gt`Check commands`}
            placeholder={gt`vp run typecheck`}
            onChange={(event) => setDraft({ ...draft, checkCommands: event.target.value })}
          />
        </label>
        <fieldset className="flex flex-wrap items-center gap-3">
          <legend className="mb-1 text-muted-foreground text-xs">
            <T>Severities that request changes</T>
          </legend>
          {SEVERITIES.map((severity) => (
            <label key={severity} className="flex items-center gap-1.5 text-xs">
              <Checkbox
                aria-label={severityLabel(severity)}
                checked={draft.blockingSeverities.includes(severity)}
                disabled={!writable}
                onCheckedChange={(checked) => toggleSeverity(severity, checked === true)}
              />
              {severityLabel(severity)}
            </label>
          ))}
        </fieldset>
        <div className="flex items-center justify-end gap-2">
          {tooLong ? (
            <span role="status" className="text-destructive-foreground text-xs">
              <T>Instructions and check commands are limited to 4,000 characters each.</T>
            </span>
          ) : null}
          <Button type="button" variant="ghost" disabled={!edited} onClick={() => setDraft(saved)}>
            <T>Discard changes</T>
          </Button>
          <Button type="button" disabled={!writable || !edited || tooLong} onClick={save}>
            <T>Save</T>
          </Button>
        </div>
      </div>
    </SettingsRow>
  );
}

/** The review model; none reviews with the project's default model. */
function ReviewModelPicker({
  value,
  disabled,
  onChange,
}: {
  readonly value: ModelSelection | null;
  readonly disabled: boolean;
  readonly onChange: (value: ModelSelection | null) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const settings = useScopedSettings();
  const { target } = useSettingsScope();
  const providersByEnvironment = useEnvironmentProviders();
  const providers =
    (target ? providersByEnvironment.get(target.environmentId) : undefined) ??
    EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, target?.projectId ?? null);
  const projectDefault = resolveDefaultModelSettingsPresentation(
    { entries, providers, settings, projectId: target?.projectId ?? null },
    resolve,
  ).selection;
  const selection = value ?? projectDefault;
  const modelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection?.instanceId,
    selection?.model,
  );
  const modelDisabledReason = useScopedModelDisabledReason(settings, entries);
  if (selection === null) {
    return (
      <span className="text-muted-foreground text-xs">
        <T>No model available</T>
      </span>
    );
  }
  return (
    <div className="flex items-center gap-1.5">
      <ProviderModelPicker
        environmentId={target?.environmentId ?? null}
        activeInstanceId={selection.instanceId}
        model={selection.model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={modelOptions}
        disabled={disabled}
        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
        {...(value === null ? { triggerLabel: gt`Project default` } : {})}
        getModelDisabledReason={modelDisabledReason}
        onInstanceModelChange={(instanceId, model) =>
          onChange(pickModelSelection(value, instanceId, model))
        }
      />
      {value !== null ? (
        <Button size="xs" variant="ghost" disabled={disabled} onClick={() => onChange(null)}>
          <T>Use project default</T>
        </Button>
      ) : null}
    </div>
  );
}
