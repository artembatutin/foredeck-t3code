import type {
  FactoryCleanupDraft,
  FactorySettingsDraft,
  FactorySettingsErrors,
} from "@t3tools/client-runtime/fd/factory";
import { msg, useGT, useMessages, type Msg } from "gt-react";

import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";

const ON_CANCEL: ReadonlyArray<{
  readonly value: FactoryCleanupDraft["onCancel"];
  readonly label: string | Msg;
}> = [
  { value: "keep_local", label: msg({ context: "a cancelled delivery's branch" })`Keep here` },
  { value: "push", label: msg({ context: "a cancelled delivery's branch" })`Push` },
  { value: "delete", label: msg({ context: "a cancelled delivery's branch" })`Delete` },
];

/** What becomes of a delivery's branch and worktree once it merged or was cancelled. */
export function DeliveryEndEditor({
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
  const { cleanup } = draft;
  const set = (change: Partial<FactoryCleanupDraft>) =>
    onDraft({ ...draft, cleanup: { ...cleanup, ...change } });
  const cancelLabel = gt`A cancelled delivery's branch`;
  const daysLabel = gt`Propose old branches for deletion`;
  const daysError = errors["cleanup.proposeAfterDays"];
  const switchRow = (
    key: "deleteRemoteAfterMerge" | "deleteLocalAfterMerge" | "removeWorktree",
    title: string,
    help?: string,
  ) => (
    <SettingsRow
      title={title}
      description={help}
      control={
        <Switch
          aria-label={title}
          disabled={disabled}
          checked={cleanup[key]}
          onCheckedChange={(checked) => set({ [key]: checked })}
        />
      }
    />
  );
  return (
    <SettingsSection
      id="factory-after-delivery"
      title={gt({ context: "Factory settings block" })`After a delivery`}
    >
      {switchRow(
        "deleteRemoteAfterMerge",
        gt`Delete the remote branch after merge`,
        gt`GitHub can do this for every pull request instead: "Automatically delete head branches" in the repository's settings there.`,
      )}
      {switchRow("deleteLocalAfterMerge", gt`Delete the local branch after merge`)}
      {switchRow(
        "removeWorktree",
        gt`Remove the worktree`,
        gt`One with uncommitted changes, or with a thread working in it, always stays, and so does its branch.`,
      )}
      <SettingsRow
        title={cancelLabel}
        description={
          cleanup.onCancel === "keep_local"
            ? gt`Stays here and is not pushed. It goes once the item is done and its commits are merged or on the remote.`
            : cleanup.onCancel === "push"
              ? gt`Is pushed and stays. It goes here once the item is done, and on the remote once merged.`
              : gt`Goes here and on the remote, merged or not. One with commits that were never pushed stays until you delete it.`
        }
        control={
          <ToggleGroup
            aria-label={cancelLabel}
            value={[cleanup.onCancel]}
            disabled={disabled}
            onValueChange={(next) => {
              const choice = ON_CANCEL.find((entry) => entry.value === next[0]);
              if (choice !== undefined) set({ onCancel: choice.value });
            }}
          >
            {ON_CANCEL.map((entry) => (
              <Toggle key={entry.value} value={entry.value}>
                {messages(entry.label)}
              </Toggle>
            ))}
          </ToggleGroup>
        }
      />
      <SettingsRow
        title={daysLabel}
        description={gt`Days after which an ended delivery's unmerged branch is listed for cleanup under Worktrees. Nothing is deleted until you confirm. Empty for never.`}
        status={daysError ? <span className="text-destructive">{daysError}</span> : undefined}
        control={
          <Input
            size="sm"
            inputMode="numeric"
            className="w-full sm:w-24"
            aria-label={daysLabel}
            aria-invalid={daysError !== undefined}
            placeholder={gt({ context: "days field left empty" })`Never`}
            disabled={disabled}
            value={cleanup.proposeAfterDays}
            onChange={(event) => set({ proposeAfterDays: event.target.value })}
          />
        }
      />
    </SettingsSection>
  );
}
