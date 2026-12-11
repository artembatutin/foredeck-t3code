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
import { useId, useState } from "react";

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
import { Label } from "../../components/ui/label";
import { Radio, RadioGroup } from "../../components/ui/radio-group";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkSupport, useWorkWritable, workCommands, workEnvironment } from "./state";

/** Leave a released version's open items where they are. */
const LEAVE = "";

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

  if (version === undefined) return null;

  const run = async (input: WorkVersionUpdateInput) => {
    setPending(true);
    const outcome = workWriteOutcome(await updateVersion({ environmentId, input }));
    setPending(false);
    if (outcome._tag !== "success") {
      setError(outcome._tag === "failed" ? outcome.message : null);
      return;
    }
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
              <Button size="sm" variant="outline" onClick={() => setDialog("unrelease")}>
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
          onRelease={(moveOpenTo) =>
            void run(
              workReleaseInput({
                sourceId,
                version,
                today: workLocalDay(new Date()),
                moveOpenTo,
              }),
            )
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
              <T>It goes back to the unreleased versions; its release date stays.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              disabled={pending}
              onClick={() => void run({ sourceId, versionId: version.id, released: false })}
            >
              <T>Unrelease</T>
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
  onRelease: (moveOpenTo: string | null) => void;
}) {
  const gt = useGT();
  const [choice, setChoice] = useState(targets[0]?.id ?? LEAVE);
  const asks = open !== null && open > 0;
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
                  : gt`${{ count: open }} items are still open.`}{" "}
            {version.releaseDate === null ? gt`Its release date becomes today.` : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {asks ? (
          <RadioGroup
            className="mx-6 mb-6 max-h-56 overflow-y-auto"
            aria-label={gt`What happens to the open items`}
            value={choice}
            onValueChange={(value) => setChoice(String(value))}
          >
            {targets.map((target) => (
              <label key={target.id} className="flex items-center gap-2 text-sm">
                <Radio value={target.id} />
                {gt`Move them to ${{ version: target.name }}`}
              </label>
            ))}
            <label className="flex items-center gap-2 text-sm">
              <Radio value={LEAVE} />
              {gt`Leave them in ${{ version: version.name }}`}
            </label>
          </RadioGroup>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            disabled={pending || open === null}
            onClick={() => onRelease(asks && choice !== LEAVE ? choice : null)}
          >
            <T context="verb, releases a fix version">Release</T>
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
  const id = useId();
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
          className="flex min-h-0 flex-col"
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
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-name`}>
                <T context="a fix version's name">Name</T>
              </Label>
              <Input
                id={`${id}-name`}
                size="sm"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-date`}>
                <T>Release date</T>
              </Label>
              <Input
                id={`${id}-date`}
                size="sm"
                type="date"
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>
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
