import type {
  AgentReviewSeverity,
  AgentReviewSettings as AgentReviewSettingsValue,
} from "@t3tools/contracts/fd/agent-review";
import {
  AGENT_REVIEW_CHECK_COMMANDS_MAX_LENGTH,
  AGENT_REVIEW_INSTRUCTIONS_MAX_LENGTH,
} from "@t3tools/contracts/fd/agent-review";
import { T, useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import {
  SettingResetButton,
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

import { providerInstanceEntriesFor } from "~/providerInstances";
import { useEnvironmentProviders } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";

import { SettingsModelPicker } from "../settings-model-picker";
import { SEVERITIES, useSeverityLabel } from "../review-findings";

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
  const { target } = useSettingsScope();
  const settings = useScopedSettings();
  const entries = useScopedProviderEntries();
  const modelDisabledReason = useScopedModelDisabledReason(
    "defaultModelSelection",
    settings,
    entries,
  );

  const row = {
    serverScoped: true,
    managedPaths: AGENT_REVIEW_MANAGED_PATHS,
  } as const;

  return (
    <>
      <SettingsRow
        {...row}
        title={gt({ context: "an AI model" })`Model`}
        description={gt`Runs Review with agent on this project's pull requests.`}
        status={
          shared
            ? undefined
            : gt`These checkouts keep different Agent review settings. Pick one checkout to edit them.`
        }
        resetAction={
          draft.modelSelection !== null ? (
            <SettingResetButton
              ariaLabel={gt`Reset review model to default`}
              disabled={!writable}
              onClick={() => setDraft({ ...draft, modelSelection: null })}
            />
          ) : null
        }
        control={
          target?.projectId ? (
            <SettingsModelPicker
              environmentId={target.environmentId}
              projectId={target.projectId}
              value={draft.modelSelection}
              defaultLabel={gt`Project default`}
              ariaLabel={gt`Review model`}
              disabled={!writable}
              getModelDisabledReason={modelDisabledReason}
              onChange={(modelSelection) => setDraft({ ...draft, modelSelection })}
            />
          ) : undefined
        }
      />
      <SettingsRow
        {...row}
        title={gt`Severities that request changes`}
        description={gt`A finding at one of these makes the review request changes.`}
        control={
          <div className="flex flex-wrap items-center gap-4">
            {SEVERITIES.map((severity) => (
              <label key={severity} className="flex min-h-6 items-center gap-2 text-sm">
                <Checkbox
                  aria-label={severityLabel(severity)}
                  checked={draft.blockingSeverities.includes(severity)}
                  disabled={!writable}
                  onCheckedChange={(checked) => toggleSeverity(severity, checked === true)}
                />
                {severityLabel(severity)}
              </label>
            ))}
          </div>
        }
      />
      <SettingsRow
        {...row}
        title={gt`Review instructions`}
        description={gt`Given to every reviewer of this project's pull requests.`}
      >
        <TextArea>
          <Textarea
            rows={3}
            value={draft.instructions}
            disabled={!writable}
            aria-label={gt`Review instructions`}
            placeholder={gt`What reviewers of this project look for`}
            onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
          />
        </TextArea>
      </SettingsRow>
      <SettingsRow
        {...row}
        title={gt`Check commands`}
        description={gt`Commands a reviewer may run to check the change, one per line.`}
      >
        <TextArea>
          <Textarea
            rows={3}
            value={draft.checkCommands}
            disabled={!writable}
            aria-label={gt`Check commands`}
            placeholder={gt`vp run typecheck`}
            onChange={(event) => setDraft({ ...draft, checkCommands: event.target.value })}
          />
        </TextArea>
      </SettingsRow>
      {edited ? (
        <div className="flex items-center justify-end gap-2 px-3 py-3 sm:px-4">
          {tooLong ? (
            <span role="status" className="min-w-0 flex-1 text-destructive-foreground text-xs">
              <T>Instructions and check commands are limited to 4,000 characters each.</T>
            </span>
          ) : null}
          <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(saved)}>
            <T>Discard changes</T>
          </Button>
          <Button type="button" size="sm" disabled={!writable || tooLong} onClick={save}>
            <T>Save</T>
          </Button>
        </div>
      ) : null}
    </>
  );
}

function TextArea({ children }: { readonly children: ReactNode }) {
  return <div className="mt-2 pb-2">{children}</div>;
}

function useScopedProviderEntries() {
  const settings = useScopedSettings();
  const { target } = useSettingsScope();
  const providersByEnvironment = useEnvironmentProviders();
  const providers =
    (target ? providersByEnvironment.get(target.environmentId) : undefined) ??
    EMPTY_SERVER_PROVIDERS;
  return providerInstanceEntriesFor(providers, settings, target?.projectId ?? null);
}
