import {
  workLocalDay,
  workTimeProgress,
  workTimeStartedAt,
  type WorkWriteOutcome,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  workDurationProblem,
  workEstimateProblem,
  type WorkItemRef,
  type WorkTimeLog,
  type WorkTimeTracking,
} from "@t3tools/contracts/fd/work-management";
import { Trash2Icon } from "lucide-react";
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
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import { randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { FdRelativeTime } from "../list-rows";
import { useWorkWritable, workCommands } from "./state";
import { useWorkToasts } from "./useWorkToasts";
import { WorkPanelSection } from "./WorkPanelSection";

/** The item panel's Time: its totals, a bar of what is logged, and its latest logs. */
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
  const setEstimate = useAtomCommand(workCommands.setEstimate);
  const writable = useWorkWritable(environmentId, workCommands.logTime, "items.time");
  const [logging, setLogging] = useState(false);
  const [duration, setDuration] = useState("");
  const [day, setDay] = useState(() => workLocalDay(new Date()));
  const [note, setNote] = useState("");
  const [estimateDraft, setEstimateDraft] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<WorkTimeLog | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const spent = time.timeSpent ?? "0m";
  const remaining = time.remaining ?? "0m";
  const progress = workTimeProgress(time);
  const summary =
    time.originalEstimate !== null
      ? gt`${{ spent }} logged of ${{ estimate: time.originalEstimate }}, ${{ remaining }} left`
      : time.remaining !== null
        ? gt`${{ spent }} logged, ${{ remaining }} left`
        : gt`${{ spent }} logged`;

  const run = async <A,>(write: () => Promise<WorkWriteOutcome<A>>) => {
    setPending(true);
    const outcome = await write();
    setPending(false);
    setError(outcome._tag === "failed" ? outcome.message : null);
    return outcome;
  };

  const removeLog = (logId: string, restoreRemaining?: string | null) =>
    run(async () =>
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
    );

  const submitLog = async () => {
    const problem = workDurationProblem(duration, "The duration");
    if (problem !== null) return setError(problem);
    const logged = duration.trim();
    const remainingBefore = time.remaining;
    const outcome = await run(async () =>
      workWriteOutcome(
        await logTime({
          environmentId,
          input: {
            ref: itemRef,
            duration: logged,
            startedAt: workTimeStartedAt(day, new Date()),
            ...(note.trim().length === 0 ? {} : { note }),
            clientRequestId: randomUUID(),
          },
        }),
      ),
    );
    if (outcome._tag !== "success") return;
    setLogging(false);
    setDuration("");
    setNote("");
    const { logId } = outcome.value;
    toasts.add({
      type: "success",
      title: gt`${{ duration: logged }} logged on ${{ key: itemKey }}`,
      actionProps: { children: gt`Undo`, onClick: () => void removeLog(logId, remainingBefore) },
    });
  };

  const saveEstimate = async (estimate: string | null) => {
    if (estimate !== null) {
      const problem = workEstimateProblem(estimate, "The");
      if (problem !== null) return setError(problem);
    }
    const outcome = await run(async () =>
      workWriteOutcome(
        await setEstimate({
          environmentId,
          input: { ref: itemRef, estimate: estimate?.trim() ?? null },
        }),
      ),
    );
    if (outcome._tag === "success") setEstimateDraft(null);
  };

  const confirmDelete = async () => {
    if (deleting === null) return;
    const outcome = await removeLog(deleting.id);
    if (outcome._tag === "success") setDeleting(null);
  };

  return (
    <WorkPanelSection
      title={<T>Time</T>}
      label={gt`Time`}
      actions={
        writable && !logging ? (
          <Button size="xs" variant="outline" onClick={() => setLogging(true)}>
            <T>Log time</T>
          </Button>
        ) : undefined
      }
    >
      <p className="text-sm">{summary}</p>
      {progress === null ? null : (
        <div
          className="h-1.5 overflow-hidden rounded-full bg-muted"
          role="meter"
          aria-label={gt`Time logged`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <div className="h-full rounded-full bg-primary" style={{ width: `${progress * 100}%` }} />
        </div>
      )}
      {estimateDraft === null ? (
        <div className="flex items-center gap-2 text-muted-foreground text-xs">
          <span>
            {time.originalEstimate === null ? (
              <T>No estimate</T>
            ) : (
              <T>
                Estimate: <Var>{time.originalEstimate}</Var>
              </T>
            )}
          </span>
          {writable ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setEstimateDraft(time.originalEstimate ?? "")}
            >
              {time.originalEstimate === null ? (
                <T>Add estimate</T>
              ) : (
                <T context="verb, changes the estimate">Change</T>
              )}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="w-32"
            size="sm"
            aria-label={gt`Original estimate`}
            placeholder="1d 4h"
            value={estimateDraft}
            onChange={(event) => setEstimateDraft(event.target.value)}
          />
          <Button
            size="xs"
            disabled={pending || estimateDraft.trim().length === 0}
            onClick={() => void saveEstimate(estimateDraft)}
          >
            <T context="verb, saves the estimate">Save</T>
          </Button>
          {time.originalEstimate === null ? null : (
            <Button
              size="xs"
              variant="outline"
              disabled={pending}
              onClick={() => void saveEstimate(null)}
            >
              <T context="verb, removes the estimate">Clear</T>
            </Button>
          )}
          <Button size="xs" variant="ghost" onClick={() => setEstimateDraft(null)}>
            <T>Cancel</T>
          </Button>
        </div>
      )}
      {logging ? (
        <div className="space-y-2 rounded-md border p-2">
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
              variant="ghost"
              onClick={() => {
                setLogging(false);
                setError(null);
              }}
            >
              <T>Cancel</T>
            </Button>
            <Button
              size="xs"
              disabled={pending || duration.trim().length === 0}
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
        <ul className="space-y-1.5" aria-label={gt`Work logs`}>
          {time.logs.map((log) => (
            <li key={log.id} className="group flex items-start gap-2 text-sm">
              <div className="min-w-0 flex-1">
                <p className="text-muted-foreground text-xs">
                  <span className="font-medium text-foreground">{log.timeSpent}</span> ·{" "}
                  {log.author?.label ?? gt({ context: "unknown work log author" })`Unknown`} ·{" "}
                  <FdRelativeTime at={log.startedAt} />
                </p>
                {log.note.length === 0 ? null : (
                  <p className="whitespace-pre-wrap break-words">{log.note}</p>
                )}
              </div>
              {writable && log.mine ? (
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Delete ${{ duration: log.timeSpent }} work log`}
                  onClick={() => setDeleting(log)}
                >
                  <Trash2Icon />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {time.logsTruncated ? (
        <p className="text-muted-foreground text-xs">
          <T>Older work logs are not shown.</T>
        </p>
      ) : null}
      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Delete the <Var>{deleting?.timeSpent}</Var> work log?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>Its time goes back to the remaining estimate in Jira.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Keep it</T>
            </AlertDialogClose>
            <Button variant="destructive" disabled={pending} onClick={() => void confirmDelete()}>
              <T context="verb, deletes the work log">Delete</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </WorkPanelSection>
  );
}
