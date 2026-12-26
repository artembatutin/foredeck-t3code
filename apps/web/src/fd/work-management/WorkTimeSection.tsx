import {
  workDurationLabel,
  workDurationSeconds,
  workLocalDay,
  workTimeFigure,
  workTimeLogCount,
  workTimeOverEstimate,
  workTimePeople,
  workTimeProgress,
  workTimeStartedAt,
  type WorkWriteOutcome,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  workDurationProblem,
  workEstimateProblem,
  workRemainingProblem,
  type WorkItemRef,
  type WorkTimeLog,
  type WorkTimeTracking,
} from "@t3tools/contracts/fd/work-management";
import { PencilIcon, Trash2Icon } from "lucide-react";
import { part, plural, T, useGT, Var } from "gt-react";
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
import { Input } from "../../components/ui/input";
import { Spinner } from "../../components/ui/spinner";
import { Textarea } from "../../components/ui/textarea";
import { cn, randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { FdCard, FdIconAction, FdRelativeTime } from "../list-rows";
import { consumeEditEscape, useEditOpener } from "./editEscape";
import { useWorkWritable, workCommands } from "./state";
import { useWorkToasts } from "./useWorkToasts";
import { WorkPanelSection } from "./WorkPanelSection";

/** What one click beside Log time logs for today. */
const QUICK_DURATIONS = ["15m", "30m", "1h", "2h"] as const;

/** A log's values as the form holds them; its own label stands in for the tracker's text. */
const logValues = (log: WorkTimeLog) => ({
  duration: workDurationLabel(log.seconds),
  day: workLocalDay(new Date(log.startedAt)),
  note: log.note,
});

const editChanged = (edit: {
  readonly log: WorkTimeLog;
  readonly duration: string;
  readonly day: string;
  readonly note: string;
}) => {
  const before = logValues(edit.log);
  return (
    edit.duration.trim() !== before.duration || edit.day !== before.day || edit.note !== before.note
  );
};

/**
 * The item panel's Time: its totals, a bar of what is logged, the time per person, and its latest
 * logs behind one control.
 */
export function WorkTimeSection({
  environmentId,
  itemKey,
  itemRef,
  time,
}: {
  readonly environmentId: EnvironmentId;
  readonly itemKey: string;
  readonly itemRef: WorkItemRef;
  readonly time: WorkTimeTracking;
}) {
  const gt = useGT();
  const toasts = useWorkToasts();
  const logTime = useAtomCommand(workCommands.logTime);
  const deleteTimeLog = useAtomCommand(workCommands.deleteTimeLog);
  const updateTimeLog = useAtomCommand(workCommands.updateTimeLog);
  const setEstimate = useAtomCommand(workCommands.setEstimate);
  const writable = useWorkWritable(environmentId, workCommands.logTime, "items.time");
  const [logging, setLogging] = useState(false);
  const { attach: attachLogOpener, returnFocus: returnToLogOpener } = useEditOpener();
  const { attach: attachEstimateOpener, returnFocus: returnToEstimateOpener } = useEditOpener();
  const [duration, setDuration] = useState("");
  const [day, setDay] = useState(() => workLocalDay(new Date()));
  const [note, setNote] = useState("");
  const [estimateDraft, setEstimateDraft] = useState<{
    readonly estimate: string;
    readonly remaining: string;
  } | null>(null);
  const [deleting, setDeleting] = useState<WorkTimeLog | null>(null);
  const [editing, setEditing] = useState<{
    readonly log: WorkTimeLog;
    readonly duration: string;
    readonly day: string;
    readonly note: string;
  } | null>(null);
  // The control whose write is in flight, which shows it; any write disables every control.
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [showLogs, setShowLogs] = useState(false);
  // Seconds of each log written here, on the owner's row until a new read of `time` holds them.
  const [added, setAdded] = useState<{
    readonly base: WorkTimeTracking;
    readonly logs: ReadonlyMap<string, number>;
  } | null>(null);
  const people = workTimePeople(time, added?.base === time ? [...added.logs.values()] : []);
  const logCount = workTimeLogCount(time, people);
  const logCountLabel = `${logCount.count}${logCount.more ? "+" : ""}`;

  const spent = workTimeFigure(time.timeSpentSeconds, time.timeSpent) ?? "0m";
  const remaining = workTimeFigure(time.remainingSeconds, time.remaining);
  const estimate = workTimeFigure(time.originalEstimateSeconds, time.originalEstimate);
  const progress = workTimeProgress(time);
  // Jira zeroes what is left once an item closes, so "0m left" would contradict an unused estimate.
  const left = remaining !== null && time.remainingSeconds !== 0;
  const summary =
    estimate !== null
      ? left
        ? gt`${{ spent }} logged of ${{ estimate }}, ${{ remaining }} left`
        : gt`${{ spent }} logged of ${{ estimate }}`
      : left
        ? gt`${{ spent }} logged, ${{ remaining }} left`
        : gt`${{ spent }} logged`;

  const openEstimate = () =>
    setEstimateDraft({
      estimate: time.originalEstimate ?? "",
      remaining: time.remaining ?? "",
    });

  const run = async <A,>(
    write: () => Promise<WorkWriteOutcome<A>>,
    control = "write",
    showError: (message: string | null) => void = setError,
  ) => {
    setPending(control);
    const outcome = await write();
    setPending(null);
    showError(outcome._tag === "failed" ? outcome.message : null);
    return outcome;
  };

  const forgetAdded = (logId: string) =>
    setAdded((current) => {
      if (current === null || !current.logs.has(logId)) return current;
      const logs = new Map(current.logs);
      logs.delete(logId);
      return { ...current, logs };
    });

  const removeLog = (
    logId: string,
    restoreRemaining?: string | null,
    showError?: (message: string | null) => void,
  ) =>
    run(
      async () =>
        workWriteOutcome(
          await deleteTimeLog({
            environmentId,
            input: {
              ref: itemRef,
              logId,
              ...(restoreRemaining === undefined ? {} : { restoreRemaining }),
            },
          }),
        ),
      "write",
      showError,
    ).then((outcome) => {
      if (outcome._tag === "success") forgetAdded(logId);
      return outcome;
    });

  const logAmount = async (
    logged: string,
    loggedDay: string,
    loggedNote: string,
    control?: string,
  ) => {
    const remainingBefore = time.remaining;
    const base = time;
    const outcome = await run(
      async () =>
        workWriteOutcome(
          await logTime({
            environmentId,
            input: {
              ref: itemRef,
              duration: logged,
              startedAt: workTimeStartedAt(loggedDay, new Date()),
              ...(loggedNote.trim().length === 0 ? {} : { note: loggedNote }),
              clientRequestId: randomUUID(),
            },
          }),
        ),
      control,
    );
    if (outcome._tag !== "success") return false;
    const { logId } = outcome.value;
    const seconds = workDurationSeconds(logged);
    if (seconds !== null) {
      setAdded((current) => ({
        base,
        logs: new Map(current?.base === base ? current.logs : []).set(logId, seconds),
      }));
    }
    toasts.add({
      type: "success",
      title: gt`${{ duration: logged }} logged on ${{ key: itemKey }}`,
      undo: {
        label: gt`Undo`,
        undone: gt`Undone. ${{ duration: logged }} is no longer logged on ${{ key: itemKey }}`,
        run: async () => (await removeLog(logId, remainingBefore))._tag === "success",
      },
    });
    return true;
  };

  const submitLog = async () => {
    const problem = workDurationProblem(duration, "The duration");
    if (problem !== null) return setError(problem);
    if (!(await logAmount(duration.trim(), day, note))) return;
    setLogging(false);
    setDuration("");
    setNote("");
  };

  const writeEstimate = (estimate: string | null, remaining?: string | null, control?: string) =>
    run(
      async () =>
        workWriteOutcome(
          await setEstimate({
            environmentId,
            input: { ref: itemRef, estimate, ...(remaining === undefined ? {} : { remaining }) },
          }),
        ),
      control,
    );

  const saveEstimate = async (clear: boolean) => {
    if (estimateDraft === null) return;
    const estimateText = estimateDraft.estimate.trim();
    const remainingText = estimateDraft.remaining.trim();
    const estimate = clear || estimateText.length === 0 ? null : estimateText;
    if (estimate !== null) {
      const problem = workEstimateProblem(estimate, "The");
      if (problem !== null) return setError(problem);
    }
    // Left as it was, the remaining estimate is Jira's to move with the original.
    const remainingChanged = remainingText !== (time.remaining ?? "");
    if (remainingChanged && remainingText.length > 0) {
      const problem = workRemainingProblem(remainingText);
      if (problem !== null) return setError(problem);
    }
    const before = { estimate: time.originalEstimate, remaining: time.remaining };
    const outcome = await writeEstimate(
      estimate,
      remainingChanged ? (remainingText.length === 0 ? null : remainingText) : undefined,
      clear ? "clear-estimate" : "save-estimate",
    );
    if (outcome._tag !== "success") return;
    setEstimateDraft(null);
    toasts.add({
      type: "success",
      title:
        estimate === null
          ? gt`Estimate cleared on ${{ key: itemKey }}`
          : gt`Estimate saved on ${{ key: itemKey }}`,
      undo: {
        label: gt`Undo`,
        undone: gt`Undone. The estimate on ${{ key: itemKey }} is back`,
        run: async () =>
          (await writeEstimate(before.estimate, before.remaining))._tag === "success",
      },
    });
  };

  const writeLog = (
    logId: string,
    values: { readonly duration: string; readonly startedAt: string; readonly note: string },
  ) =>
    run(async () =>
      workWriteOutcome(
        await updateTimeLog({ environmentId, input: { ref: itemRef, logId, ...values } }),
      ),
    );

  const closeEdit = () => {
    setEditing(null);
    setError(null);
  };

  const saveEdit = async () => {
    if (editing === null || !editChanged(editing)) return;
    const { log } = editing;
    const duration = editing.duration.trim();
    const problem = workDurationProblem(duration, "The duration");
    if (problem !== null) return setError(problem);
    const before = logValues(log);
    // An unchanged day keeps the log's own start; a new one keeps its time of day.
    const startedAt =
      editing.day === before.day
        ? log.startedAt
        : workTimeStartedAt(editing.day, new Date(log.startedAt));
    const outcome = await writeLog(log.id, { duration, startedAt, note: editing.note });
    if (outcome._tag !== "success") return;
    setEditing(null);
    toasts.add({
      type: "success",
      title: gt`Work log changed to ${{ duration }} on ${{ key: itemKey }}`,
      undo: {
        label: gt`Undo`,
        undone: gt`Undone. The work log on ${{ key: itemKey }} is back to ${{ duration: before.duration }}`,
        run: async () =>
          (
            await writeLog(log.id, {
              duration: before.duration,
              startedAt: log.startedAt,
              note: log.note,
            })
          )._tag === "success",
      },
    });
  };

  const deletingDuration = deleting === null ? null : workDurationLabel(deleting.seconds);

  const confirmDelete = async () => {
    if (deleting === null) return;
    const outcome = await removeLog(deleting.id, undefined, setDeleteError);
    if (outcome._tag === "success") setDeleting(null);
  };

  return (
    <WorkPanelSection
      title={<T>Time</T>}
      label={gt`Time`}
      actions={
        writable && !logging ? (
          <div className="flex items-center gap-1">
            {QUICK_DURATIONS.map((amount) => (
              <Button
                key={amount}
                size="xs"
                variant="ghost"
                disabled={pending !== null}
                aria-label={gt`Log ${{ duration: amount }} for today`}
                aria-busy={pending === amount}
                onClick={() => void logAmount(amount, workLocalDay(new Date()), "", amount)}
              >
                {pending === amount ? <Spinner size="xs" /> : null}+{amount}
              </Button>
            ))}
            <Button
              ref={attachLogOpener}
              size="xs"
              variant="outline"
              onClick={() => setLogging(true)}
            >
              <T>Log time</T>
            </Button>
          </div>
        ) : undefined
      }
    >
      <FdCard>
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 text-sm">{summary}</p>
          {!writable || estimateDraft !== null ? null : estimate === null ? (
            <Button ref={attachEstimateOpener} size="xs" variant="ghost" onClick={openEstimate}>
              <T>Add estimate</T>
            </Button>
          ) : (
            <FdIconAction
              ref={attachEstimateOpener}
              label={gt`Change estimate`}
              onClick={openEstimate}
            >
              <PencilIcon />
            </FdIconAction>
          )}
        </div>
        {progress === null ? null : (
          <div
            className="h-1.5 overflow-hidden rounded-full bg-muted-foreground/20"
            role="meter"
            aria-label={gt`Time logged`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
          >
            <div
              className={cn(
                "h-full rounded-full",
                workTimeOverEstimate(time) ? "bg-warning" : "bg-primary",
              )}
              style={{ width: `${progress * 100}%` }}
            />
          </div>
        )}
        {estimateDraft === null ? null : (
          <div
            className="flex flex-wrap items-center gap-2"
            onKeyDown={(event) => {
              if (!consumeEditEscape(event)) return;
              returnToEstimateOpener();
              setEstimateDraft(null);
            }}
          >
            <label className="flex items-center gap-1.5 text-muted-foreground text-xs">
              <T context="the original estimate">Estimate</T>
              <Input
                className="w-28"
                size="sm"
                aria-label={gt`Original estimate`}
                placeholder="1d 4h"
                value={estimateDraft.estimate}
                onChange={(event) =>
                  setEstimateDraft({ ...estimateDraft, estimate: event.target.value })
                }
              />
            </label>
            <label className="flex items-center gap-1.5 text-muted-foreground text-xs">
              <T context="the remaining estimate">Remaining</T>
              <Input
                className="w-28"
                size="sm"
                aria-label={gt`Remaining estimate`}
                placeholder="4h"
                value={estimateDraft.remaining}
                onChange={(event) =>
                  setEstimateDraft({ ...estimateDraft, remaining: event.target.value })
                }
              />
            </label>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                size="xs"
                disabled={
                  pending !== null ||
                  (estimateDraft.estimate.trim().length === 0 &&
                    estimateDraft.remaining.trim().length === 0)
                }
                onClick={() => void saveEstimate(false)}
              >
                {pending === "save-estimate" ? (
                  <T context="saving the estimate">Saving…</T>
                ) : (
                  <T context="verb, saves the estimate">Save</T>
                )}
              </Button>
              {time.originalEstimate === null ? null : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={pending !== null}
                  onClick={() => void saveEstimate(true)}
                >
                  <T context="verb, removes the estimate">Clear</T>
                </Button>
              )}
              <Button size="xs" variant="outline" onClick={() => setEstimateDraft(null)}>
                <T>Cancel</T>
              </Button>
            </div>
          </div>
        )}
        {people === null || people.length === 0 ? null : (
          <ul className="space-y-1" aria-label={gt`Time per person`}>
            {people.map((row) => (
              <li
                key={row.person?.id ?? (row.mine ? "mine" : "unknown")}
                className="flex items-baseline gap-2 text-sm"
              >
                <span className="min-w-0 flex-1 truncate">
                  {row.person?.label ??
                    (row.mine
                      ? gt({ context: "the signed-in person's own time" })`You`
                      : gt({ context: "unknown work log author" })`Unknown`)}
                </span>
                <span className="font-medium">{workDurationLabel(row.seconds)}</span>
                <span className="w-16 text-right text-muted-foreground text-xs">
                  {gt`${plural(
                    { count: row.logs },
                    {
                      one: part`${{ count: row.logs }} log`,
                      other: part`${{ count: row.logs }} logs`,
                    },
                  )}`}
                </span>
              </li>
            ))}
          </ul>
        )}
        {time.peopleLatest === undefined ? null : (
          <p className="text-muted-foreground text-xs">
            <T>
              These totals count the latest <Var>{time.peopleLatest}</Var> work logs.
            </T>
          </p>
        )}
        {logging ? (
          <div
            className="space-y-2 border-t pt-2"
            onKeyDown={(event) => {
              // The typed amount, day and note stay for the next Log time.
              if (!consumeEditEscape(event)) return;
              returnToLogOpener();
              setLogging(false);
              setError(null);
            }}
          >
            <div className="flex flex-wrap gap-2">
              <Input
                className="w-32"
                size="sm"
                aria-label={gt`Time spent`}
                placeholder="1h 30m"
                value={duration}
                onChange={(event) => setDuration(event.target.value)}
              />
              <Input
                className="w-40"
                size="sm"
                type="date"
                aria-label={gt`Day worked`}
                value={day}
                onChange={(event) => setDay(event.target.value || workLocalDay(new Date()))}
              />
            </div>
            <Textarea
              aria-label={gt`Work log note`}
              placeholder={gt`What was done (optional)`}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
            <div className="flex justify-end gap-2">
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setLogging(false);
                  setError(null);
                }}
              >
                <T>Cancel</T>
              </Button>
              <Button
                size="xs"
                disabled={pending !== null || duration.trim().length === 0}
                onClick={() => void submitLog()}
              >
                <T context="verb, records the time">Log</T>
              </Button>
            </div>
          </div>
        ) : null}
        {error === null ? null : (
          <p role="alert" className="text-destructive text-xs">
            {error}
          </p>
        )}
        {time.logs.length === 0 ? null : (
          <div>
            <Button
              size="xs"
              variant="ghost"
              aria-expanded={showLogs}
              onClick={() => {
                if (showLogs) closeEdit();
                setShowLogs(!showLogs);
              }}
            >
              {showLogs ? (
                <T>
                  Hide work logs (<Var>{logCountLabel}</Var>)
                </T>
              ) : (
                <T>
                  Show work logs (<Var>{logCountLabel}</Var>)
                </T>
              )}
            </Button>
          </div>
        )}
        {!showLogs || time.logs.length === 0 ? null : (
          <ul className="-mx-2 -mb-2 divide-y border-t" aria-label={gt`Work logs`}>
            {time.logs.map((log) =>
              editing?.log.id === log.id ? (
                <li
                  key={log.id}
                  className="space-y-2 p-2"
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.preventDefault();
                    event.stopPropagation();
                    closeEdit();
                  }}
                >
                  <div className="flex flex-wrap gap-2">
                    <Input
                      className="w-32"
                      size="sm"
                      aria-label={gt`Time spent`}
                      placeholder="1h 30m"
                      value={editing.duration}
                      onChange={(event) => setEditing({ ...editing, duration: event.target.value })}
                    />
                    <Input
                      className="w-40"
                      size="sm"
                      type="date"
                      aria-label={gt`Day worked`}
                      value={editing.day}
                      onChange={(event) =>
                        setEditing({
                          ...editing,
                          day: event.target.value || logValues(log).day,
                        })
                      }
                    />
                  </div>
                  <Textarea
                    aria-label={gt`Work log note`}
                    placeholder={gt`What was done (optional)`}
                    value={editing.note}
                    onChange={(event) => setEditing({ ...editing, note: event.target.value })}
                  />
                  <div className="flex justify-end gap-2">
                    <Button size="xs" variant="outline" onClick={closeEdit}>
                      <T>Cancel</T>
                    </Button>
                    <Button
                      size="xs"
                      disabled={
                        pending !== null ||
                        editing.duration.trim().length === 0 ||
                        !editChanged(editing)
                      }
                      onClick={() => void saveEdit()}
                    >
                      <T context="verb, saves the work log">Save</T>
                    </Button>
                  </div>
                </li>
              ) : (
                <li key={log.id} className="flex items-start gap-1 px-2 py-1.5 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="text-muted-foreground text-xs">
                      <span className="font-medium text-foreground">
                        {workDurationLabel(log.seconds)}
                      </span>{" "}
                      · {log.author?.label ?? gt({ context: "unknown work log author" })`Unknown`} ·{" "}
                      <FdRelativeTime at={log.startedAt} />
                    </p>
                    {log.note.length === 0 ? null : (
                      <p className="whitespace-pre-wrap break-words">{log.note}</p>
                    )}
                  </div>
                  {writable && log.mine ? (
                    <>
                      <FdIconAction
                        label={gt`Edit ${{ duration: workDurationLabel(log.seconds) }} work log`}
                        onClick={() => {
                          setEditing({ log, ...logValues(log) });
                          setError(null);
                        }}
                      >
                        <PencilIcon />
                      </FdIconAction>
                      <FdIconAction
                        variant="ghost-destructive"
                        label={gt`Delete ${{ duration: workDurationLabel(log.seconds) }} work log`}
                        onClick={() => {
                          setDeleteError(null);
                          setDeleting(log);
                        }}
                      >
                        <Trash2Icon />
                      </FdIconAction>
                    </>
                  ) : null}
                </li>
              ),
            )}
          </ul>
        )}
        {showLogs && time.logsTruncated ? (
          <p className="pt-2 text-muted-foreground text-xs">
            <T>Older work logs are not shown.</T>
          </p>
        ) : null}
      </FdCard>
      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open && !pending) setDeleting(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Delete the <Var>{deletingDuration}</Var> work log?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>Its time goes back to the remaining estimate in Jira.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError === null ? null : (
            <p role="alert" className="px-6 pb-4 text-destructive text-xs">
              {deleteError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogClose
              render={<Button size="sm" variant="outline" disabled={pending !== null} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              size="sm"
              variant="destructive"
              disabled={pending !== null}
              onClick={() => void confirmDelete()}
            >
              {pending !== null ? (
                <T context="a work log delete is running">Deleting…</T>
              ) : (
                <T>Delete work log</T>
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </WorkPanelSection>
  );
}
