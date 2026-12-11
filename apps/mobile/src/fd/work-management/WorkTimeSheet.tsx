import {
  workDurationLabel,
  workLocalDay,
  workTimeFigure,
  workTimeStartedAt,
  type WorkWriteOutcome,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  workDurationProblem,
  type WorkItemDetail,
  type WorkTimeLog,
  type WorkTimeTracking,
} from "@t3tools/contracts/fd/work-management";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Alert, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { relativeTime } from "../../lib/time";
import { uuidv4 } from "../../lib/uuid";
import { useAtomCommand } from "../../state/use-atom-command";
import { Field, MenuRow, Rows, WorkSheet } from "./shared";
import { useWorkWritable, workCommands } from "./state";

type Gt = ReturnType<typeof useGT>;

/** An item's three totals in one line: what is logged, of what estimate, and what is left. */
export const workTimeSummary = (time: WorkTimeTracking, gt: Gt): string => {
  const spent = workTimeFigure(time.timeSpentSeconds, time.timeSpent) ?? "0m";
  const remaining = workTimeFigure(time.remainingSeconds, time.remaining);
  const estimate = workTimeFigure(time.originalEstimateSeconds, time.originalEstimate);
  return estimate !== null
    ? gt`${{ spent }} logged of ${{ estimate }}, ${{ remaining: remaining ?? "0m" }} left`
    : remaining !== null
      ? gt`${{ spent }} logged, ${{ remaining }} left`
      : gt`${{ spent }} logged`;
};

const DAYS_OFFERED = 7;

/** Today and the six days before it, as `YYYY-MM-DD` with what the menu says of each. */
const recentDays = (now: Date, gt: Gt) =>
  Array.from({ length: DAYS_OFFERED }, (_, back) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    return {
      day: workLocalDay(date),
      label:
        back === 0
          ? gt({ context: "the day time was worked" })`Today`
          : back === 1
            ? gt({ context: "the day time was worked" })`Yesterday`
            : date.toLocaleDateString(undefined, {
                weekday: "short",
                month: "short",
                day: "numeric",
              }),
    };
  });

interface Logged {
  readonly message: string;
  readonly logId: string;
  /** The remaining estimate before the log, which its undo restores. */
  readonly remainingBefore: string | null;
}

/** An item's Time: its totals, its latest logs, and a form that logs time on a day of the week. */
export function WorkTimeSheet({
  environmentId,
  item,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: WorkItemDetail;
}) {
  const gt = useGT();
  const m = useMessages();
  const logTime = useAtomCommand(workCommands.logTime);
  const deleteTimeLog = useAtomCommand(workCommands.deleteTimeLog);
  const writable =
    useWorkWritable(environmentId, workCommands.logTime, "items.time") && item.invalid === null;
  const [duration, setDuration] = useState("");
  const [days] = useState(() => recentDays(new Date(), gt));
  const [day, setDay] = useState(() => days[0]!.day);
  const [note, setNote] = useState("");
  const [logged, setLogged] = useState<Logged | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const time = item.time;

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
            ref: item.ref,
            logId,
            ...(restoreRemaining === undefined ? {} : { restoreRemaining }),
          },
        }),
      ),
    );

  const submit = async () => {
    const problem = workDurationProblem(duration, "The duration");
    if (problem !== null) return setError(problem);
    const spent = duration.trim();
    const remainingBefore = time?.remaining ?? null;
    const outcome = await run(async () =>
      workWriteOutcome(
        await logTime({
          environmentId,
          input: {
            ref: item.ref,
            duration: spent,
            startedAt: workTimeStartedAt(day, new Date()),
            ...(note.trim().length === 0 ? {} : { note }),
            clientRequestId: uuidv4(),
          },
        }),
      ),
    );
    if (outcome._tag !== "success") return;
    setDuration("");
    setNote("");
    setLogged({
      message: gt`${{ duration: spent }} logged on ${{ key: item.key }}`,
      logId: outcome.value.logId,
      remainingBefore,
    });
  };

  const undo = async (undone: Logged) => {
    const outcome = await removeLog(undone.logId, undone.remainingBefore);
    if (outcome._tag === "success") setLogged(null);
  };

  const confirmDelete = (log: WorkTimeLog) =>
    Alert.alert(
      gt`Delete the ${{ duration: workDurationLabel(log.seconds) }} work log?`,
      gt`Its time goes back to the remaining estimate in Jira.`,
      [
        { text: gt`Keep it`, style: "cancel" },
        {
          text: gt({ context: "verb, deletes the work log" })`Delete`,
          style: "destructive",
          onPress: () => void removeLog(log.id),
        },
      ],
    );

  const dayLabel = days.find((entry) => entry.day === day)?.label ?? day;
  return (
    <WorkSheet
      title={gt`Time`}
      subtitle={item.key}
      busy={pending}
      footer={
        writable ? (
          <Button
            fullWidth
            tone="contrast"
            label={gt({ context: "verb, records the time" })`Log time`}
            loading={pending}
            disabled={duration.trim().length === 0}
            onPress={() => void submit()}
          />
        ) : undefined
      }
    >
      {time === undefined ? null : (
        <Text className="px-1 text-sm text-foreground">{workTimeSummary(time, gt)}</Text>
      )}
      {logged !== null ? (
        <View className="flex-row items-center gap-3 rounded-2xl bg-grouped-card px-4 py-2">
          <Text className="min-w-0 flex-1 text-sm font-t3-medium text-foreground">
            {logged.message}
          </Text>
          <Button size="compact" tone="text" label={gt`Undo`} onPress={() => void undo(logged)} />
        </View>
      ) : null}
      {writable ? (
        <>
          <Field label={gt`Time spent`} hint={gt`Such as 30m, 1h 30m or 1d.`}>
            <AppTextInput
              accessibilityLabel={gt`Time spent`}
              placeholder="1h 30m"
              value={duration}
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={setDuration}
            />
          </Field>
          <ListSection>
            <MenuRow
              label={gt`Day worked`}
              detail={dayLabel}
              accessibilityLabel={gt`Change the day worked`}
              actions={days.map((entry) => ({
                id: entry.day,
                title: entry.label,
                state: entry.day === day ? ("on" as const) : ("off" as const),
              }))}
              onSelect={setDay}
            />
          </ListSection>
          <Field label={gt`Work log note`}>
            <AppTextInput
              accessibilityLabel={gt`Work log note`}
              placeholder={gt`What was done (optional)`}
              className="min-h-20"
              multiline
              textAlignVertical="top"
              value={note}
              onChangeText={setNote}
            />
          </Field>
        </>
      ) : null}
      {error ? <ErrorBanner message={error} /> : null}
      {time === undefined || time.logs.length === 0 ? null : (
        <ListSection
          title={gt`Work logs`}
          {...(time.logsTruncated ? { footer: gt`Older work logs are not shown.` } : {})}
        >
          <Rows>
            {time.logs.map((log) => (
              <View key={log.id} className="flex-row items-center bg-grouped-card">
                <View className="min-w-0 flex-1">
                  <ListRowLayout
                    label={`${workDurationLabel(log.seconds)} · ${
                      log.author?.label ?? gt({ context: "unknown work log author" })`Unknown`
                    } · ${gt`${{ time: relativeTime(log.startedAt, undefined, m) }} ago`}`}
                    {...(log.note.length === 0 ? {} : { description: log.note })}
                  />
                </View>
                {writable && log.mine ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Delete ${{ duration: workDurationLabel(log.seconds) }} work log`}
                    className="size-11 items-center justify-center active:opacity-60"
                    onPress={() => confirmDelete(log)}
                  >
                    <SymbolView name="trash" size={16} tintColorClassName="accent-icon-muted" />
                  </Pressable>
                ) : null}
              </View>
            ))}
          </Rows>
        </ListSection>
      )}
      {time !== undefined && time.logs.length === 0 ? (
        <Text className="px-1 text-sm text-foreground-muted">
          <T>No work logged yet.</T>
        </Text>
      ) : null}
    </WorkSheet>
  );
}
