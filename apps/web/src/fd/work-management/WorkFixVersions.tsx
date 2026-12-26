import {
  workVersionChoices,
  workVersionCountChanges,
  type WorkWriteOutcome,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { removeWorkLabel } from "./removeWorkLabel";
import { useWorkToasts } from "./useWorkToasts";
import { useWorkWritable, workCommands, workEnvironment } from "./state";
import { withVersionCounts } from "./versionCounts";
import { WorkSearchPicker } from "./WorkSearchPicker";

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
            onRemove={(name) => void remove(name)}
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
 * The Add version picker: the item's versions first, picking one removes it, then the project's
 * unreleased versions, found by name. A name none has offers a create row, which opens a form to
 * check it and date it before `onCreate`, since a created version is shared with the whole
 * project.
 */
export function WorkVersionPicker({
  environmentId,
  sourceId,
  current,
  onAdd,
  onRemove,
  onCreate,
}: {
  environmentId: EnvironmentId;
  sourceId: WorkSourceId;
  current: ReadonlyArray<string>;
  onAdd: (name: string) => void;
  onRemove: (name: string) => void;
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
  const needle = search.trim().toLowerCase();
  const rows = [
    ...current
      .filter((name) => name.toLowerCase().includes(needle))
      .map((name) => ({
        key: `chosen:${name}`,
        label: name,
        chosen: true,
        pick: "remove" as const,
      })),
    ...choices.map((version) => ({
      key: version.id,
      label: version.name,
      detail: version.releaseDate ?? undefined,
      pick: "add" as const,
    })),
    ...(creatable === null
      ? []
      : [
          {
            key: "\u0000create",
            label: gt`Create version ${{ version: creatable }}`,
            create: true,
            pick: "create" as const,
          },
        ]),
  ];

  const closePicker = () => {
    setOpen(false);
    setSearch("");
    setDraft(null);
  };
  const createAndAdd = (chosen: WorkVersionDraft) => {
    closePicker();
    onCreate(chosen);
  };

  return (
    <WorkSearchPicker
      trigger={<Button size="sm" variant="ghost" />}
      triggerLabel={gt`Add version`}
      triggerContent={
        <>
          <PlusIcon />
          {gt`Add version`}
        </>
      }
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : closePicker())}
      // The create row swaps the list for its form, in the same popup; other rows close it.
      stayOpen
      rows={rows}
      query={search}
      onQueryChange={setSearch}
      onPick={(row) => {
        if (row.pick === "create") return setDraft({ name: search.trim(), releaseDate: "" });
        closePicker();
        if (row.pick === "remove") onRemove(row.label);
        else onAdd(row.label);
      }}
      inputLabel={gt`Find a version`}
      placeholder={gt`Find a version`}
      empty={versions.data ? gt`No version matches.` : gt`Loading versions…`}
      status={
        versions.error ? <p className="text-destructive text-xs">{versions.error}</p> : undefined
      }
    >
      {draft === null ? undefined : (
        <form
          className="space-y-2 p-3"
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
            <Button type="button" size="xs" variant="outline" onClick={() => setDraft(null)}>
              {gt`Cancel`}
            </Button>
            <Button type="submit" size="xs" disabled={draft.name.trim() === ""}>
              {gt({ context: "create a fix version" })`Create`}
            </Button>
          </div>
        </form>
      )}
    </WorkSearchPicker>
  );
}
