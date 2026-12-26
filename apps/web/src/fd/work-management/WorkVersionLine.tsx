import {
  workLocalDay,
  workReleaseInput,
  workReleaseTargets,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkSourceId,
  WorkVersion,
  WorkVersionUpdateInput,
} from "@t3tools/contracts/fd/work-management";
import { T, useGT, useLocale, Var } from "gt-react";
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
import { Label } from "../../components/ui/label";
import { Radio, RadioGroup } from "../../components/ui/radio-group";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { FdCard } from "../list-rows";
import { useWorkSupport, useWorkWritable, workCommands, workEnvironment } from "./state";
import { useWorkToasts } from "./useWorkToasts";
import { useHeldVersionCounts } from "./versionCounts";

/**
 * Versions Work dated on release in this app session, so an unrelease offers to clear that date
 * by default. Module state, since the line remounts whenever the filter changes.
 */
const datedOnRelease = new Set<string>();

/** A release date such as 2026-12-11 as the locale writes a short day, such as "11 Dec". */
const shortDay = (date: string, locale: string) => {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year ?? 0, (month ?? 1) - 1, day ?? 1).toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
  });
};

type Counts = { readonly total: number; readonly open: number };
const withHeld = (read: Counts, held: Counts): Counts => {
  const total = Math.max(0, read.total + held.total);
  return { total, open: Math.min(total, Math.max(0, read.open + held.open)) };
};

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
  const locale = useLocale();
  const toasts = useWorkToasts();
  const supported = useWorkSupport().get(environmentId)?.features.has("versions.release") === true;
  const writable = useWorkWritable(environmentId, workCommands.updateVersion, "versions.release");
  const updateVersion = useAtomCommand(workCommands.updateVersion);
  const versions = useEnvironmentQuery(
    workEnvironment.versions({ environmentId, input: { sourceId } }),
  ).data?.versions;
  const version = versions?.find((entry) => entry.name.toLowerCase() === name.trim().toLowerCase());
  const progressQuery = useEnvironmentQuery(
    version === undefined || !supported
      ? null
      : workEnvironment.versionProgress({
          environmentId,
          input: { sourceId, versionId: version.id },
        }),
  );
  // Item writes still settling, or not yet read back, count at once.
  const held = useHeldVersionCounts(environmentId, sourceId, name, progressQuery.dataUpdatedAt);
  const progress = progressQuery.data === null ? null : withHeld(progressQuery.data, held);
  const [dialog, setDialog] = useState<"release" | "unrelease" | "edit" | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A failure inside an open dialog shows there, where its button was pressed.
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [clearDate, setClearDate] = useState(false);

  if (version === undefined) return null;
  const sessionKey = `${environmentId}:${sourceId}:${version.id}`;

  /** Writes `input`, returning the version, or null with its error handed to `showError`. */
  const write = async (input: WorkVersionUpdateInput, showError = setError) => {
    const outcome = workWriteOutcome(await updateVersion({ environmentId, input }));
    if (outcome._tag !== "success") {
      showError(outcome._tag === "failed" ? outcome.message : null);
      return null;
    }
    setError(null);
    return outcome.value;
  };

  const run = async (input: WorkVersionUpdateInput) => {
    setPending(true);
    const written = await write(input, setDialogError);
    setPending(false);
    if (written === null) return;
    if (input.released === true && version.releaseDate === null) datedOnRelease.add(sessionKey);
    else if (input.released !== undefined) datedOnRelease.delete(sessionKey);
    setDialog(null);
    if (written.name !== version.name) onRenamed(written.name);
    if (input.released !== undefined) announce(input, written);
  };

  /**
   * Answers a release or unrelease with a toast whose Undo puts back the released state and date
   * the version had. A release that moved open items offers no Undo, since it would not move them back.
   */
  const announce = (input: WorkVersionUpdateInput, written: WorkVersion) => {
    const name = written.name;
    const date = written.releaseDate === null ? null : shortDay(written.releaseDate, locale);
    const moved = input.moveOpenTo === undefined ? 0 : (progress?.open ?? 0);
    const title = input.released
      ? date === null
        ? gt`Released ${{ version: name }}`
        : gt`Released ${{ version: name }}, ${{ date }}`
      : gt`Unreleased ${{ version: name }}`;
    if (input.released && moved > 0) {
      const target = versions?.find((entry) => entry.id === input.moveOpenTo)?.name ?? "";
      toasts.add({
        type: "success",
        title,
        description:
          moved === 1
            ? gt`1 item moved to ${{ target }}`
            : gt`${{ count: moved }} items moved to ${{ target }}`,
      });
      return;
    }
    const previous = { released: version.released, releaseDate: version.releaseDate };
    toasts.add({
      type: "success",
      title,
      undo: {
        label: gt`Undo`,
        undone: previous.released
          ? gt`Undone. ${{ version: name }} is released again`
          : gt`Undone. ${{ version: name }} is unreleased again`,
        run: async () => {
          const undone = await write({ sourceId, versionId: version.id, ...previous });
          if (undone === null) return false;
          if (!previous.released) datedOnRelease.delete(sessionKey);
          return true;
        },
      },
    });
  };

  const openDialog = (next: "release" | "unrelease" | "edit") => {
    setDialogError(null);
    setDialog(next);
  };

  const done = progress === null ? null : progress.total - progress.open;
  return (
    <div
      className="space-y-1"
      role="group"
      aria-label={gt`Fix version ${{ version: version.name }}`}
    >
      <FdCard className="flex flex-wrap items-center gap-x-3 gap-y-1 space-y-0 text-sm">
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
        {progress === null ? null : (
          <span className="text-muted-foreground tabular-nums">
            {gt`${{ done }} of ${{ total: progress.total }} done`}
          </span>
        )}
        <div className="min-w-0 flex-1" />
        {writable ? (
          <>
            <Button size="xs" variant="ghost" onClick={() => openDialog("edit")}>
              <T context="verb, edits a fix version">Edit</T>
            </Button>
            {version.released ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setClearDate(datedOnRelease.has(sessionKey));
                  openDialog("unrelease");
                }}
              >
                <T>Unrelease</T>
              </Button>
            ) : (
              <Button size="xs" variant="outline" onClick={() => openDialog("release")}>
                <T context="verb, releases a fix version">Release</T>
              </Button>
            )}
          </>
        ) : null}
      </FdCard>
      {error ? <p className="text-destructive text-xs">{error}</p> : null}
      {dialog === "release" ? (
        <ReleaseDialog
          version={version}
          open={progress?.open ?? null}
          targets={workReleaseTargets(versions ?? [], version)}
          pending={pending}
          error={dialogError}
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
          <WorkDialogError error={dialogError} className="mx-6 my-2 text-destructive text-xs" />
          <AlertDialogFooter>
            <AlertDialogClose render={<Button size="sm" variant="outline" disabled={pending} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              size="sm"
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
          error={dialogError}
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
  error,
  onClose,
  onRelease,
}: {
  version: WorkVersion;
  /** The version's open items, or null while they are counted. */
  open: number | null;
  targets: ReadonlyArray<WorkVersion>;
  pending: boolean;
  error: string | null;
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
          <WorkDialogError error={error} />
        </div>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button size="sm" variant="outline" disabled={pending} />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            size="sm"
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
  error,
  onClose,
  onSave,
}: {
  version: WorkVersion;
  pending: boolean;
  error: string | null;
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
              <WorkDialogError error={error} />
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" size="sm" variant="outline" />}>
              <T>Cancel</T>
            </DialogClose>
            <Button
              size="sm"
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

function WorkDialogError({
  error,
  className = "text-destructive text-xs",
}: {
  error: string | null;
  className?: string;
}) {
  return error === null ? null : (
    <p role="alert" className={className}>
      {error}
    </p>
  );
}

/** More fix versions than this in the filter share one summary line instead of a line each. */
const MAX_VERSION_LINES = 3;

/**
 * The lines above a list narrowed to fix versions: one per version in release-date order, undated
 * last, or past three a single line naming how many there are and their date range.
 */
export function WorkVersionLines({
  environmentId,
  sourceId,
  names,
  onRenamed,
}: {
  environmentId: EnvironmentId;
  sourceId: WorkSourceId;
  names: ReadonlyArray<string>;
  onRenamed: (from: string, to: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const versions = useEnvironmentQuery(
    workEnvironment.versions({ environmentId, input: { sourceId } }),
  ).data?.versions;
  const dateOf = (name: string) =>
    versions?.find((entry) => entry.name.toLowerCase() === name.trim().toLowerCase())
      ?.releaseDate ?? null;
  const dated = names.flatMap((name) => {
    const date = dateOf(name);
    return date === null ? [] : [date];
  });

  if (names.length > MAX_VERSION_LINES) {
    const sorted = dated.toSorted();
    const from = sorted[0] === undefined ? null : shortDay(sorted[0], locale);
    const to = sorted.at(-1) === undefined ? null : shortDay(sorted.at(-1)!, locale);
    const count = names.length;
    return (
      <div
        className="text-muted-foreground rounded-md border px-3 py-2 text-sm tabular-nums"
        role="group"
        aria-label={gt`Fix versions`}
      >
        {from === null || to === null
          ? gt`${{ count }} fix versions`
          : from === to
            ? gt`${{ count }} fix versions, ${{ date: from }}`
            : gt`${{ count }} fix versions, ${{ from }} to ${{ to }}`}
      </div>
    );
  }

  const ordered = names.toSorted((left, right) => {
    const a = dateOf(left);
    const b = dateOf(right);
    if (a === b) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return a < b ? -1 : 1;
  });
  return (
    <div className="space-y-2">
      {ordered.map((name) => (
        <WorkVersionLine
          key={`${sourceId}:${name}`}
          environmentId={environmentId}
          sourceId={sourceId}
          name={name}
          onRenamed={(next) => onRenamed(name, next)}
        />
      ))}
    </div>
  );
}
