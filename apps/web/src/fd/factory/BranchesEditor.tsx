import type {
  FactoryBranchesDraft,
  FactorySettingsDraft,
  FactorySettingsErrors,
} from "@t3tools/client-runtime/fd/factory";
import { msg, useGT, useMessages, type Msg } from "gt-react";

import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";

const TOP_LEVEL_STARTS: ReadonlyArray<{
  readonly value: FactoryBranchesDraft["topLevelStart"];
  readonly label: string | Msg;
}> = [
  { value: "default", label: msg({ context: "where new work branches start" })`Default branch` },
  { value: "checkout", label: msg({ context: "where new work branches start" })`Checkout` },
];

/** Where new work branches start, how a parent's branch is named and how its pull request opens. */
export function BranchesEditor({
  draft,
  errors,
  disabled,
  onDraft,
}: {
  draft: FactorySettingsDraft;
  errors: FactorySettingsErrors;
  disabled: boolean;
  onDraft: (draft: FactorySettingsDraft) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { branches } = draft;
  const setBranches = (change: Partial<FactoryBranchesDraft>) =>
    onDraft({ ...draft, branches: { ...branches, ...change } });
  const startLabel = gt`Top-level items start from`;
  const patternLabel = gt`Parent branch pattern`;
  const patternError = errors["branches.parentBranchPattern"];
  const draftLabel = gt`Parent pull request as draft`;
  return (
    <SettingsSection
      id="factory-branches"
      title={gt({ context: "Factory settings block" })`Branches`}
    >
      <SettingsRow
        title={startLabel}
        description={
          branches.topLevelStart === "default"
            ? gt`An item with no parent starts from the remote's default branch, freshly fetched.`
            : gt`An item with no parent starts from what the project folder has checked out.`
        }
        control={
          <ToggleGroup
            aria-label={startLabel}
            value={[branches.topLevelStart]}
            disabled={disabled}
            onValueChange={(next) => {
              const start = TOP_LEVEL_STARTS.find((entry) => entry.value === next[0]);
              if (start !== undefined) setBranches({ topLevelStart: start.value });
            }}
          >
            {TOP_LEVEL_STARTS.map((entry) => (
              <Toggle key={entry.value} value={entry.value}>
                {messages(entry.label)}
              </Toggle>
            ))}
          </ToggleGroup>
        }
      />
      <SettingsRow
        title={patternLabel}
        description={gt`The branch a parent item's children build on: ${{ keyToken: "{key}" }} is its key, ${{ slugToken: "{slug}" }} its title.`}
        status={patternError ? <span className="text-destructive">{patternError}</span> : undefined}
        control={
          <Input
            size="sm"
            font="mono"
            className="w-full sm:w-56"
            aria-label={patternLabel}
            aria-invalid={patternError !== undefined}
            disabled={disabled}
            value={branches.parentBranchPattern}
            onChange={(event) => setBranches({ parentBranchPattern: event.target.value })}
          />
        }
      />
      <SettingsRow
        title={draftLabel}
        description={gt`Opens a parent branch's pull request as a draft once all its children are done.`}
        control={
          <Switch
            aria-label={draftLabel}
            disabled={disabled}
            checked={branches.parentPullRequestDraft}
            onCheckedChange={(parentPullRequestDraft) => setBranches({ parentPullRequestDraft })}
          />
        }
      />
    </SettingsSection>
  );
}
