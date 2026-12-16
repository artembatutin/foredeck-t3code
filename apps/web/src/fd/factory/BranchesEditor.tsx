import type {
  FactoryBranchesDraft,
  FactorySettingsDraft,
  FactorySettingsErrors,
} from "@t3tools/client-runtime/fd/factory";
import { msg, useGT, useMessages, type Msg } from "gt-react";

import { Input } from "../../components/ui/input";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { FdSwitchRow } from "../settings-rows";
import { FactorySettingsHeading } from "./FactorySettingsHeading";

/** The Branches block's name, which its heading and the Factory settings link to it share. */
export const BRANCHES_LABEL = msg({ context: "Factory settings block" })`Branches`;
export const BRANCHES_ID = "factory-branches";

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
  return (
    <div className="space-y-2">
      <FactorySettingsHeading id={BRANCHES_ID}>{messages(BRANCHES_LABEL)}</FactorySettingsHeading>
      <ol className="divide-y rounded-md border text-xs">
        <li className="flex items-center justify-between gap-3 p-3">
          <div>
            <p className="font-medium">{startLabel}</p>
            <p className="text-muted-foreground">
              {branches.topLevelStart === "default"
                ? gt`An item with no parent starts from the remote's default branch, freshly fetched.`
                : gt`An item with no parent starts from what the project folder has checked out.`}
            </p>
          </div>
          <ToggleGroup
            aria-label={startLabel}
            className="shrink-0"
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
        </li>
        <li className="p-3">
          <label className="block space-y-1">
            <span className="font-medium">{patternLabel}</span>
            <span className="block text-muted-foreground">
              {gt`The branch a parent item's children build on: ${{ keyToken: "{key}" }} is its key, ${{ slugToken: "{slug}" }} its title.`}
            </span>
            <Input
              size="sm"
              aria-label={patternLabel}
              aria-invalid={patternError !== undefined}
              disabled={disabled}
              value={branches.parentBranchPattern}
              onChange={(event) => setBranches({ parentBranchPattern: event.target.value })}
            />
            {patternError ? <span className="block text-destructive">{patternError}</span> : null}
          </label>
        </li>
        <li className="p-3">
          <FdSwitchRow
            label={<span className="font-medium">{gt`Parent pull request as draft`}</span>}
            help={gt`Opens a parent branch's pull request as a draft once all its children are done.`}
            disabled={disabled}
            checked={branches.parentPullRequestDraft}
            onCheckedChange={(parentPullRequestDraft) => setBranches({ parentPullRequestDraft })}
          />
        </li>
      </ol>
    </div>
  );
}
