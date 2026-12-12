import {
  workVersionChoices,
  workVersionCountChanges,
  type WorkWriteOutcome,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  WorkItemDetail,
  WorkItemPatch,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { PlusIcon, XIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { removeWorkLabel } from "./removeWorkLabel";
import { useWorkToasts } from "./useWorkToasts";
import { useWorkWritable, workCommands, workEnvironment } from "./state";
import { withVersionCounts } from "./versionCounts";

type VersionsPatch = NonNullable<WorkItemPatch["fixVersions"]>;

/**
 * The item's Fix versions row: its versions as chips, each removable with an Undo, and the Add
 * version picker.
 */
export function WorkFixVersionsRow({
  environmentId,
  item,
  writable,
  update,
}: {
  environmentId: EnvironmentId;
  item: WorkItemDetail;
  writable: boolean;
  update: (patch: Omit<WorkItemPatch, "ref">) => Promise<WorkWriteOutcome<unknown>>;
}) {
  const gt = useGT();
  const toasts = useWorkToasts();
  const createVersion = useAtomCommand(workCommands.createVersion);
  /**
   * Versions being created or added, shown dimmed until the item reads them back; `saved` once
   * the write succeeded, as the item's refetch comes after it.
   */
  const [adding, setAdding] = useState<
    ReadonlyArray<{ readonly name: string; readonly saved: boolean }>
  >([]);
  const [error, setError] = useState<string | null>(null);
  const current = item.fixVersions ?? [];
  // Each patch comes from a chip, the picker or an Undo, so it removes versions the item has and
  // adds ones it lacks, even when an Undo runs after the item was read again.
  const change = (patch: VersionsPatch) =>
    withVersionCounts(
      environmentId,
      item.ref.sourceId,
      workVersionCountChanges(
        { fixVersions: patch.remove, status: item.status },
        { fixVersions: patch },
      ),
      () => update({ fixVersions: patch }),
    );
  const unread = adding.filter((entry) => !(entry.saved && current.includes(entry.name)));
  // A saved version the item has now read back is its own chip; drop it so a later removal
  // does not bring the dimmed one back.
  if (unread.length !== adding.length) setAdding(unread);
  const startAdding = (name: string) =>
    setAdding((entries) => [
      ...entries.filter((entry) => entry.name !== name),
      { name, saved: false },
    ]);
  const dropAdding = (name: string) =>
    setAdding((entries) => entries.filter((entry) => entry.name !== name));

  const add = async (name: string) => {
    startAdding(name);
    const outcome = await change({ add: [name], remove: [] });
    // A failed write drops the dimmed chip; the item's row says why.
    if (outcome._tag !== "success") return dropAdding(name);
    setAdding((entries) =>
      entries.map((entry) => (entry.name === name ? { name, saved: true } : entry)),
    );
  };

  const createAndAdd = async ({ name, releaseDate }: WorkVersionDraft) => {
    startAdding(name);
    const outcome = workWriteOutcome(
      await createVersion({
        environmentId,
        input: {
          sourceId: item.ref.sourceId,
          name,
          ...(releaseDate === "" ? {} : { releaseDate }),
        },
      }),
    );
    if (outcome._tag !== "success") {
      dropAdding(name);
      setError(outcome._tag === "failed" ? outcome.message : null);
      return;
    }
    setError(null);
    if (outcome.value.name !== name) dropAdding(name);
    await add(outcome.value.name);
  };

  const remove = (name: string) =>
    removeWorkLabel({
      label: name,
      title: gt`${{ key: item.key }}: fix version ${{ version: name }} removed`,
      undoLabel: gt`Undo`,
      undone: gt`Undone. ${{ key: item.key }} has fix version ${{ version: name }} again`,
      changeLabels: change,
      toasts,
    });

  const label = gt`Fix versions`;
  return (
    <div className="space-y-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={label}>
        <span className="shrink-0 text-muted-foreground text-xs">{label}</span>
        {current.length === 0 && !writable ? (
          <span className="text-muted-foreground text-xs">{gt({
            context: "no fix versions",
          })`None`}</span>
        ) : null}
        {current.map((name) =>
          writable ? (
            <Badge
              key={name}
              variant="secondary"
              size="control"
              render={
                <button
                  type="button"
                  aria-label={gt`Remove fix version ${{ version: name }}`}
                  onClick={() => void remove(name)}
                />
              }
            >
              {name}
              <XIcon aria-hidden />
            </Badge>
          ) : (
            <Badge key={name} variant="secondary">
              {name}
            </Badge>
          ),
        )}
        {unread
          .map((entry) => entry.name)
          .filter((name) => !current.includes(name))
          .map((name) => (
            <span key={name} className="opacity-60" aria-busy="true">
              <Badge variant="secondary">{name}</Badge>
            </span>
          ))}
        {writable ? (
          <WorkVersionPicker
            environmentId={environmentId}
            sourceId={item.ref.sourceId}
            current={current}
            onAdd={(name) => void add(name)}
            onCreate={(draft) => void createAndAdd(draft)}
          />
        ) : null}
      </div>
      {error ? <p className="text-destructive text-xs">{error}</p> : null}
    </div>
  );
}

/** A version's name and optional `YYYY-MM-DD` release date, as the create form takes them. */
export interface WorkVersionDraft {
  readonly name: string;
  readonly releaseDate: string;
}

/**
 * The Add version picker: the project's unreleased versions not in `current`, found by name. A
 * name none has opens a form to check it and date it before `onCreate`, since a created version
 * is shared with the whole project.
 */
export function WorkVersionPicker({
  environmentId,
  sourceId,
  current,
  onAdd,
  onCreate,
}: {
  environmentId: EnvironmentId;
  sourceId: WorkSourceId;
  current: ReadonlyArray<string>;
  onAdd: (name: string) => void;
  onCreate: (draft: WorkVersionDraft) => void;
}) {
  const gt = useGT();
  const canCreate = useWorkWritable(environmentId, workCommands.createVersion, "items.write");
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<{ name: string; releaseDate: string } | null>(null);
  // The project's versions are asked for only while the picker is open.
  const versions = useEnvironmentQuery(
    open ? workEnvironment.versions({ environmentId, input: { sourceId } }) : null,
  );
  const { choices, create } = workVersionChoices(versions.data?.versions ?? [], current, search);
  // Only once the versions are read, so a name the project has is never created again.
  const creatable = canCreate && versions.data ? create : null;

  const startCreate = (name: string) => setDraft({ name, releaseDate: "" });
  const closePicker = () => {
    setOpen(false);
    setSearch("");
    setDraft(null);
  };
  const add = (name: string) => {
    closePicker();
    onAdd(name);
  };
  const createAndAdd = (chosen: WorkVersionDraft) => {
    closePicker();
    onCreate(chosen);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else closePicker();
      }}
    >
      <PopoverTrigger render={<Button size="sm" variant="ghost" />}>
        <PlusIcon />
        {gt`Add version`}
      </PopoverTrigger>
      <PopoverPopup width="sm" align="start" padding="compact">
        {draft !== null ? (
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              const name = draft.name.trim();
              if (name !== "") createAndAdd({ ...draft, name });
            }}
          >
            <label className="block space-y-1">
              <span className="text-muted-foreground text-xs">{gt`Name`}</span>
              <Input
                aria-label={gt`Version name`}
                value={draft.name}
                size="sm"
                autoFocus
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-muted-foreground text-xs">{gt`Release date (optional)`}</span>
              <Input
                aria-label={gt`Release date`}
                type="date"
                value={draft.releaseDate}
                size="sm"
                onChange={(event) => setDraft({ ...draft, releaseDate: event.target.value })}
              />
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
                {gt`Cancel`}
              </Button>
              <Button type="submit" size="sm" disabled={draft.name.trim() === ""}>
                {gt({ context: "create a fix version" })`Create`}
              </Button>
            </div>
          </form>
        ) : (
          <div className="space-y-2">
            <Input
              aria-label={gt`Find a version`}
              placeholder={gt`Find a version`}
              value={search}
              size="sm"
              autoFocus
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                const first = choices[0];
                if (first !== undefined) add(first.name);
                else if (creatable !== null) startCreate(creatable);
              }}
            />
            <div className="max-h-56 overflow-y-auto">
              {choices.map((version) => (
                <VersionRow
                  key={version.id}
                  label={version.name}
                  detail={version.releaseDate ?? undefined}
                  onSelect={() => add(version.name)}
                />
              ))}
              {creatable !== null ? (
                <VersionRow
                  label={gt`Create ${{ version: creatable }}`}
                  onSelect={() => startCreate(creatable)}
                />
              ) : null}
              {versions.error ? (
                <p className="px-2 text-destructive text-xs">{versions.error}</p>
              ) : null}
            </div>
          </div>
        )}
      </PopoverPopup>
    </Popover>
  );
}

function VersionRow({
  label,
  detail,
  onSelect,
}: {
  label: string;
  detail?: string | undefined;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className="flex min-h-6 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={onSelect}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {detail === undefined ? null : (
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{detail}</span>
      )}
    </button>
  );
}
