import {
  workVersionChoices,
  type WorkWriteOutcome,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkItemDetail, WorkItemPatch } from "@t3tools/contracts/fd/work-management";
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

type VersionsPatch = NonNullable<WorkItemPatch["fixVersions"]>;

/**
 * The item's Fix versions row: its versions as chips, each removable with an Undo, and a picker
 * of the project's unreleased versions that creates the typed one when none has its name.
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
  const canCreate = useWorkWritable(environmentId, workCommands.createVersion, "items.write");
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The project's versions are asked for only while the picker is open.
  const versions = useEnvironmentQuery(
    open && writable
      ? workEnvironment.versions({ environmentId, input: { sourceId: item.ref.sourceId } })
      : null,
  );
  const current = item.fixVersions ?? [];
  const { choices, create } = workVersionChoices(versions.data?.versions ?? [], current, search);
  // Only once the versions are read, so a name the project has is never created again.
  const creatable = canCreate && versions.data ? create : null;
  const change = (patch: VersionsPatch) => update({ fixVersions: patch });

  const add = async (name: string) => {
    setOpen(false);
    setSearch("");
    await change({ add: [name], remove: [] });
  };

  const createAndAdd = async (name: string) => {
    setPending(true);
    const outcome = workWriteOutcome(
      await createVersion({ environmentId, input: { sourceId: item.ref.sourceId, name } }),
    );
    setPending(false);
    if (outcome._tag !== "success") {
      setError(outcome._tag === "failed" ? outcome.message : null);
      return;
    }
    setError(null);
    await add(outcome.value.name);
  };

  const remove = (name: string) =>
    removeWorkLabel({
      label: name,
      title: gt`${{ key: item.key }}: fix version ${{ version: name }} removed`,
      undoLabel: gt`Undo`,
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
        {writable ? (
          <Popover
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              if (!next) setSearch("");
            }}
          >
            <PopoverTrigger render={<Button size="sm" variant="ghost" />}>
              <PlusIcon />
              {gt`Add version`}
            </PopoverTrigger>
            <PopoverPopup width="sm" align="start" padding="compact">
              <div className="space-y-2">
                <Input
                  aria-label={gt`Find a version`}
                  placeholder={gt`Find a version`}
                  value={search}
                  size="sm"
                  autoFocus
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || pending) return;
                    const first = choices[0];
                    if (first !== undefined) void add(first.name);
                    else if (creatable !== null) void createAndAdd(creatable);
                  }}
                />
                <div className="max-h-56 overflow-y-auto">
                  {choices.map((version) => (
                    <VersionRow
                      key={version.id}
                      label={version.name}
                      detail={version.releaseDate ?? undefined}
                      onSelect={() => void add(version.name)}
                    />
                  ))}
                  {creatable !== null ? (
                    <VersionRow
                      label={gt`Create ${{ version: creatable }}`}
                      disabled={pending}
                      onSelect={() => void createAndAdd(creatable)}
                    />
                  ) : null}
                  {versions.error ? (
                    <p className="px-2 text-destructive text-xs">{versions.error}</p>
                  ) : null}
                </div>
              </div>
            </PopoverPopup>
          </Popover>
        ) : null}
      </div>
      {error ? <p className="text-destructive text-xs">{error}</p> : null}
    </div>
  );
}

function VersionRow({
  label,
  detail,
  disabled = false,
  onSelect,
}: {
  label: string;
  detail?: string | undefined;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      className="flex min-h-6 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
      onClick={onSelect}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {detail === undefined ? null : (
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{detail}</span>
      )}
    </button>
  );
}
