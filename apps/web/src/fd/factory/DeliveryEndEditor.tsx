import type {
  FactoryCleanupDraft,
  FactorySettingsDraft,
  FactorySettingsErrors,
} from "@t3tools/client-runtime/fd/factory";
import { msg, useGT, useMessages, type Msg } from "gt-react";

import { Input } from "../../components/ui/input";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { FdSwitchRow } from "../settings-rows";
import { FactorySettingsHeading } from "./FactorySettingsHeading";

/** The block's name, which its heading and the Factory settings link to it share. */
export const DELIVERY_END_LABEL = msg({ context: "Factory settings block" })`After a delivery`;
export const DELIVERY_END_ID = "factory-after-delivery";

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
  return (
    <div className="space-y-2">
      <FactorySettingsHeading id={DELIVERY_END_ID}>
        {messages(DELIVERY_END_LABEL)}
      </FactorySettingsHeading>
      <ol className="divide-y rounded-md border text-xs">
        <li className="p-3">
          <FdSwitchRow
            label={<span className="font-medium">{gt`Delete the remote branch after merge`}</span>}
            help={gt`GitHub can do this for every pull request instead: "Automatically delete head branches" in the repository's settings there.`}
            disabled={disabled}
            checked={cleanup.deleteRemoteAfterMerge}
            onCheckedChange={(deleteRemoteAfterMerge) => set({ deleteRemoteAfterMerge })}
          />
        </li>
        <li className="p-3">
          <FdSwitchRow
            label={<span className="font-medium">{gt`Delete the local branch after merge`}</span>}
            disabled={disabled}
            checked={cleanup.deleteLocalAfterMerge}
            onCheckedChange={(deleteLocalAfterMerge) => set({ deleteLocalAfterMerge })}
          />
        </li>
        <li className="p-3">
          <FdSwitchRow
            label={<span className="font-medium">{gt`Remove the worktree`}</span>}
            help={gt`One with uncommitted changes, or with a thread working in it, always stays, and so does its branch.`}
            disabled={disabled}
            checked={cleanup.removeWorktree}
            onCheckedChange={(removeWorktree) => set({ removeWorktree })}
          />
        </li>
        <li className="flex flex-wrap items-center justify-between gap-3 p-3">
          <div className="min-w-0 flex-1 basis-56">
            <p className="font-medium">{cancelLabel}</p>
            <p className="text-muted-foreground">
              {cleanup.onCancel === "keep_local"
                ? gt`Stays here and is not pushed. It goes once the item is done and its commits are merged or on the remote.`
                : cleanup.onCancel === "push"
                  ? gt`Is pushed and stays. It goes here once the item is done, and on the remote once merged.`
                  : gt`Goes here and on the remote, merged or not. One with commits that were never pushed stays until you delete it.`}
            </p>
          </div>
          <ToggleGroup
            aria-label={cancelLabel}
            className="shrink-0"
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
        </li>
        <li className="p-3">
          <label className="block space-y-1">
            <span className="font-medium">{daysLabel}</span>
            <span className="block text-muted-foreground">
              {gt`Days after which an ended delivery's unmerged branch is listed for cleanup under Worktrees. Nothing is deleted until you confirm. Empty for never.`}
            </span>
            <Input
              size="sm"
              inputMode="numeric"
              aria-label={daysLabel}
              aria-invalid={daysError !== undefined}
              disabled={disabled}
              value={cleanup.proposeAfterDays}
              onChange={(event) => set({ proposeAfterDays: event.target.value })}
            />
            {daysError ? <span className="block text-destructive">{daysError}</span> : null}
          </label>
        </li>
      </ol>
    </div>
  );
}
