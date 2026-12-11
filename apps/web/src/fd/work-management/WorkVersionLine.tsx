import {
  workLocalDay,
  workReleaseInput,
  workReleaseTargets,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  WorkSourceId,
  WorkVersion,
  WorkVersionUpdateInput,
} from "@t3tools/contracts/fd/work-management";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  useComboboxFilter,
} from "../../components/ui/combobox";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Radio, RadioGroup } from "../../components/ui/radio-group";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkSupport, useWorkWritable, workCommands, workEnvironment } from "./state";

/**
 * Versions Work dated on release in this app session, so an unrelease offers to clear that date
 * by default. Module state, since the line remounts whenever the filter changes.
 */
const datedOnRelease = new Set<string>();

/**
 * The line above a list narrowed to one fix version: its name, release date and how many of its
 * items are done, with Release or Unrelease and Edit where this session may write Work.
 */
export function WorkVersionLine({
  environmentId,
  sourceId,
  name,
  onRenamed,
}: {
  environmentId: EnvironmentId;
  sourceId: WorkSourceId;
  name: string;
  onRenamed: (name: string) => void;
}) {
  const gt = useGT();
  const supported = useWorkSupport().get(environmentId)?.features.has("versions.release") === true;
  const writable = useWorkWritable(environmentId, workCommands.updateVersion, "versions.release");
  const updateVersion = useAtomCommand(workCommands.updateVersion);
  const versions = useEnvironmentQuery(
    workEnvironment.versions({ environmentId, input: { sourceId } }),
  ).data?.versions;
  const version = versions?.find((entry) => entry.name.toLowerCase() === name.trim().toLowerCase());
  const progress = useEnvironmentQuery(
    version === undefined || !supported
      ? null
      : workEnvironment.versionProgress({
          environmentId,
          input: { sourceId, versionId: version.id },
        }),
  ).data;
  const [dialog, setDialog] = useState<"release" | "unrelease" | "edit" | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clearDate, setClearDate] = useState(false);

  if (version === undefined) return null;
  const sessionKey = `${environmentId}:${sourceId}:${version.id}`;

  const run = async (input: WorkVersionUpdateInput) => {
    setPending(true);
    const outcome = workWriteOutcome(await updateVersion({ environmentId, input }));
    setPending(false);
    if (outcome._tag !== "success") {
      setError(outcome._tag === "failed" ? outcome.message : null);
      return;
    }
    if (input.released === true && version.releaseDate === null) datedOnRelease.add(sessionKey);
    else if (input.released !== undefined) datedOnRelease.delete(sessionKey);
    setError(null);
    setDialog(null);
    if (outcome.value.name !== version.name) onRenamed(outcome.value.name);
  };

  const done = progress === null || progress === undefined ? null : progress.total - progress.open;
  return (
    <div
      className="space-y-1"
      role="group"
      aria-label={gt`Fix version ${{ version: version.name }}`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-sm">
        <span className="font-medium">{version.name}</span>
        <span className="text-muted-foreground tabular-nums">
          {version.released
            ? version.releaseDate === null
              ? gt`Released`
              : gt`Released ${{ date: version.releaseDate }}`
            : version.releaseDate === null
              ? gt`No release date`
              : gt`Release date ${{ date: version.releaseDate }}`}
        </span>
        {progress === null || progress === undefined ? null : (
          <span className="text-muted-foreground tabular-nums">
            {gt`${{ done }} of ${{ total: progress.total }} done`}
          </span>
        )}
        <div className="min-w-0 flex-1" />
        {writable ? (
          <>
            <Button size="sm" variant="ghost" onClick={() => setDialog("edit")}>
              <T context="verb, edits a fix version">Edit</T>
            </Button>
            {version.released ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setClearDate(datedOnRelease.has(sessionKey));
                  setDialog("unrelease");
                }}
              >
                <T>Unrelease</T>
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setDialog("release")}>
                <T context="verb, releases a fix version">Release</T>
              </Button>
            )}
          </>
        ) : null}
      </div>
      {error ? <p className="text-destructive text-xs">{error}</p> : null}
      {dialog === "release" ? (
        <ReleaseDialog
          version={version}
          open={progress?.open ?? null}
          targets={workReleaseTargets(versions ?? [], version)}
          pending={pending}
          onClose={() => setDialog(null)}
          onRelease={(releaseDate, moveOpenTo) =>
            void run(workReleaseInput({ sourceId, version, releaseDate, moveOpenTo }))
          }
        />
      ) : null}
      <AlertDialog
        open={dialog === "unrelease"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Unrelease <Var>{version.name}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>It goes back to the unreleased versions.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {version.releaseDate === null ? null : (
            <label className="mx-6 flex items-center gap-2 text-sm">
              <Checkbox
                checked={clearDate}
                onCheckedChange={(checked) => setClearDate(checked === true)}
              />
              {gt`Clear its release date`}
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={pending} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              disabled={pending}
              onClick={() =>
                void run({
                  sourceId,
                  versionId: version.id,
                  released: false,
                  ...(clearDate && version.releaseDate !== null ? { releaseDate: null } : {}),
                })
              }
            >
              {pending ? <T>Unreleasing…</T> : <T>Unrelease</T>}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      {dialog === "edit" ? (
        <EditDialog
          version={version}
          pending={pending}
          onClose={() => setDialog(null)}
          onSave={(patch) => void run({ sourceId, versionId: version.id, ...patch })}
        />
      ) : null}
    </div>
  );
}

function ReleaseDialog({
  version,
  open,
  targets,
  pending,
  onClose,
  onRelease,
}: {
  version: WorkVersion;
  /** The version's open items, or null while they are counted. */
  open: number | null;
  targets: ReadonlyArray<WorkVersion>;
  pending: boolean;
  onClose: () => void;
  onRelease: (releaseDate: string, moveOpenTo: string | null) => void;
}) {
  const gt = useGT();
  const [date, setDate] = useState(() => version.releaseDate ?? workLocalDay(new Date()));
  const [move, setMove] = useState(false);
  const [target, setTarget] = useState<WorkVersion | null>(null);
  const { contains } = useComboboxFilter();
  const asks = open !== null && open > 0;
  const moveOpenTo = asks && move ? (target?.id ?? null) : null;
  return (
    <AlertDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>
              Release <Var>{version.name}</Var>?
            </T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {open === null
              ? gt`Counting its open items…`
              : open === 0
                ? gt`All of its items are done.`
                : open === 1
                  ? gt`1 item is still open.`
                  : gt`${{ count: open }} items are still open.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="min-h-0 space-y-3 overflow-y-auto px-6 pb-6">
          <label className="block space-y-1">
            <span className="text-muted-foreground text-xs">{gt`Release date`}</span>
            <Input
              aria-label={gt`Release date`}
              size="sm"
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          {asks ? (
            <RadioGroup
              aria-label={gt`What happens to the open items`}
              value={move ? "move" : "leave"}
              onValueChange={(value) => setMove(value === "move")}
            >
              <label className="flex items-center gap-2 text-sm">
                <Radio value="leave" />
                {gt`Leave them in this version`}
              </label>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <label className="flex items-center gap-2">
                  <Radio value="move" disabled={targets.length === 0} />
                  {gt`Move them to`}
                </label>
                <Combobox
                  items={targets}
                  itemToStringLabel={(entry: WorkVersion) => entry.name}
                  itemToStringValue={(entry: WorkVersion) => entry.id}
                  filter={(entry: WorkVersion, query) => contains(entry.name, query)}
                  value={target}
                  disabled={targets.length === 0}
                  onValueChange={(entry) => {
                    setTarget(entry);
                    if (entry !== null) setMove(true);
                  }}
                  autoHighlight
                >
                  <div className="w-44">
                    <ComboboxInput
                      aria-label={gt`Version to move them to`}
                      placeholder={targets.length === 0 ? gt`No other version` : gt`Find a version`}
                      size="sm"
                    />
                  </div>
                  <ComboboxPopup>
                    <ComboboxEmpty>{gt`No version matches.`}</ComboboxEmpty>
                    <ComboboxList scrollAreaClassName="max-h-64">
                      {(entry: WorkVersion) => (
                        <ComboboxItem key={entry.id} value={entry}>
                          {entry.name}
                        </ComboboxItem>
                      )}
                    </ComboboxList>
                  </ComboboxPopup>
                </Combobox>
              </div>
            </RadioGroup>
          ) : null}
        </div>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" disabled={pending} />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            disabled={pending || open === null || date === "" || (asks && move && target === null)}
            onClick={() => onRelease(date, moveOpenTo)}
          >
            {pending ? (
              <T context="a fix version is being released">Releasing…</T>
            ) : (
              <T context="verb, releases a fix version">Release</T>
            )}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

function EditDialog({
  version,
  pending,
  onClose,
  onSave,
}: {
  version: WorkVersion;
  pending: boolean;
  onClose: () => void;
  onSave: (patch: { readonly name?: string; readonly releaseDate?: string | null }) => void;
}) {
  const gt = useGT();
  const [name, setName] = useState(version.name);
  const [date, setDate] = useState(version.releaseDate ?? "");
  const trimmed = name.trim();
  const releaseDate = date === "" ? null : date;
  const patch = {
    ...(trimmed === version.name ? {} : { name: trimmed }),
    ...(releaseDate === version.releaseDate ? {} : { releaseDate }),
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup className="max-w-sm">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (trimmed !== "" && Object.keys(patch).length > 0) onSave(patch);
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>
                Edit <Var>{version.name}</Var>
              </T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3">
              <Input
                aria-label={gt`Version name`}
                size="sm"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <Input
                aria-label={gt`Release date`}
                size="sm"
                type="date"
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </DialogClose>
            <Button
              type="submit"
              disabled={pending || trimmed === "" || Object.keys(patch).length === 0}
            >
              <T>Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
