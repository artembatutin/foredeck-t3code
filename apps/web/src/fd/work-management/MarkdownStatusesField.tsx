import type { EnvironmentId } from "@t3tools/contracts";
import {
  isWorkNativeStatus,
  WORK_MARKDOWN_EXTRA_STATUSES_MAX,
  type WorkNativeStatus,
  type WorkSource,
} from "@t3tools/contracts/fd/work-management";
import { T, useGT, useMessages } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  canAddMarkdownStatus,
  isBuiltInStatus,
  type MarkdownStatusDraft,
  markdownStatusesDraft,
  markdownStatusesSave,
  markdownStatusIdOf,
  moveMarkdownStatus,
} from "./markdownStatuses";
import { STATUS_LABELS, workCommandError } from "./shared";
import { workCommands } from "./state";

const COUNTS_AS: ReadonlyArray<WorkNativeStatus> = ["todo", "in_progress", "done", "cancelled"];

/**
 * A Markdown source's statuses in board order: Work's own four, which stay, and the owner's, each
 * a `status` value its task files may carry and the Work status it counts as.
 */
export function MarkdownStatusesField({
  environmentId,
  source,
  disabled,
  onMessage,
}: {
  readonly environmentId: EnvironmentId;
  readonly source: WorkSource;
  readonly disabled: boolean;
  readonly onMessage: (text: string, ok: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const save = useAtomCommand(workCommands.saveSource);
  const [drafts, setDrafts] = useState(() => markdownStatusesDraft(source) ?? []);
  const [saving, setSaving] = useState(false);
  const { save: input, invalid } = markdownStatusesSave(source, drafts);

  const change = (key: string, patch: Partial<MarkdownStatusDraft>) =>
    setDrafts((current) =>
      current.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)),
    );

  const submit = async () => {
    if (input === null) return;
    setSaving(true);
    const result = await save({ environmentId, input });
    setSaving(false);
    if (result._tag === "Failure") onMessage(workCommandError(result), false);
    else onMessage(gt`Saved.`, true);
  };

  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <span className="block text-muted-foreground text-xs">
          <T>Statuses</T>
        </span>
        <p className="text-muted-foreground/80 text-xs">
          <T>
            The board shows a column for each, in this order. A task file's status field holds the
            id. What Work does by itself, such as starting a thread, keeps to its own four.
          </T>
        </p>
      </div>
      <ol className="space-y-1.5">
        {drafts.map((draft, index) => {
          const builtIn = isBuiltInStatus(draft);
          const name =
            builtIn && isWorkNativeStatus(draft.id)
              ? messages(STATUS_LABELS[draft.id])
              : draft.name;
          return (
            <li key={draft.key} className="flex flex-wrap items-center gap-1.5">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Move ${{ status: name }} up`}
                disabled={disabled || index === 0}
                onClick={() => setDrafts((current) => moveMarkdownStatus(current, index, -1))}
              >
                <ArrowUpIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Move ${{ status: name }} down`}
                disabled={disabled || index === drafts.length - 1}
                onClick={() => setDrafts((current) => moveMarkdownStatus(current, index, 1))}
              >
                <ArrowDownIcon />
              </Button>
              <Input
                size="sm"
                className="w-40"
                aria-label={gt`Status name`}
                placeholder={gt`In review`}
                value={name}
                disabled={disabled || builtIn}
                onChange={(event) => change(draft.key, { name: event.target.value })}
              />
              <Input
                size="sm"
                font="mono"
                className="w-36"
                aria-label={gt`Status id`}
                placeholder={markdownStatusIdOf(draft.name) || "in_review"}
                value={draft.id}
                disabled={disabled || builtIn}
                onChange={(event) => change(draft.key, { id: event.target.value })}
              />
              <Select
                value={draft.status}
                disabled={disabled || builtIn}
                onValueChange={(value) => {
                  if (isWorkNativeStatus(value)) change(draft.key, { status: value });
                }}
              >
                <SelectTrigger aria-label={gt`Counts as`} className="w-36" size="sm">
                  <SelectValue>{messages(STATUS_LABELS[draft.status])}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {COUNTS_AS.map((status) => (
                    <SelectItem key={status} value={status}>
                      {messages(STATUS_LABELS[status])}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {builtIn ? null : (
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Remove ${{ status: name }}`}
                  disabled={disabled}
                  onClick={() =>
                    setDrafts((current) => current.filter((other) => other.key !== draft.key))
                  }
                >
                  <XIcon />
                </Button>
              )}
            </li>
          );
        })}
      </ol>
      {invalid ? (
        <p className="text-destructive-foreground text-xs">
          <T>
            Give each status a name and its own id of lowercase letters, digits and underscores.
          </T>
        </p>
      ) : null}
      <div className="flex justify-between gap-2">
        <Button
          size="xs"
          variant="ghost"
          disabled={disabled || !canAddMarkdownStatus(drafts)}
          title={
            canAddMarkdownStatus(drafts)
              ? undefined
              : gt`A source can have at most ${{ count: WORK_MARKDOWN_EXTRA_STATUSES_MAX }} statuses of its own.`
          }
          onClick={() =>
            setDrafts((current) => [
              ...current,
              { key: randomUUID(), id: "", name: "", status: "in_progress" },
            ])
          }
        >
          <PlusIcon />
          <T>Add status</T>
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={disabled || saving || input === null}
          onClick={() => void submit()}
        >
          <T context="verb, saves a source's statuses">Save</T>
        </Button>
      </div>
    </div>
  );
}
