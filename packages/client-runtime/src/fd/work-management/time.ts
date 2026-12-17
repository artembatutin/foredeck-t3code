import type { WorkTimePersonTotal, WorkTimeTracking } from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";

/** How much of the original estimate is logged, from 0 to 1; null without an estimate. */
export const workTimeProgress = (time: WorkTimeTracking): number | null => {
  const estimate = time.originalEstimateSeconds ?? 0;
  if (estimate <= 0) return null;
  return Math.min(1, (time.timeSpentSeconds ?? 0) / estimate);
};

/** Whether more is logged than the original estimate allows. */
export const workTimeOverEstimate = (time: WorkTimeTracking): boolean =>
  time.originalEstimateSeconds !== null &&
  (time.timeSpentSeconds ?? 0) > time.originalEstimateSeconds;

const pad = (value: number) => String(value).padStart(2, "0");

/** `YYYY-MM-DD` of `now` in the viewer's own time zone, as a date input holds it. */
export const workLocalDay = (now: Date): string =>
  `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

/** When time logged for `day` started: that local day at `now`'s time of day, as an ISO instant. */
export const workTimeStartedAt = (day: string, now: Date): string => {
  const [year, month, date] = day.split("-").map(Number);
  const local = DateTime.makeZonedUnsafe(now, { timeZone: DateTime.zoneMakeLocal() });
  if (year === undefined || month === undefined || date === undefined) {
    return DateTime.formatIso(local);
  }
  return DateTime.formatIso(DateTime.setParts(local, { year, month, day: date }));
};

/** A duration as Time shows every figure: minutes under an hour, then hours and minutes. */
export const workDurationLabel = (seconds: number): string => {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 60)}h ${rest}m`;
};

/** A total in Time's style from its seconds, else as the source wrote it; null without either. */
export const workTimeFigure = (seconds: number | null, text: string | null): string | null =>
  seconds !== null ? workDurationLabel(seconds) : text;

/** Seconds per unit in Jira's default time tracking: a day of 8 hours, a week of 5 days. */
const UNIT_SECONDS: Record<string, number> = { w: 144_000, d: 28_800, h: 3_600, m: 60 };

/** The seconds of a duration such as `1h 30m` by Jira's default days and weeks; null if unreadable. */
export const workDurationSeconds = (value: string): number | null => {
  let total = 0;
  for (const part of value.trim().split(/\s+/)) {
    const match = /^(\d+)([wdhm])$/.exec(part);
    if (match === null) return null;
    total += Number(match[1]) * UNIT_SECONDS[match[2]!]!;
  }
  return total;
};

/**
 * `time`'s totals per person, most first, with `added`, the seconds of each log the signed-in
 * account wrote since `time` was read, on that account's row. Null from a server that sends none.
 */
export const workTimePeople = (
  time: WorkTimeTracking,
  added: ReadonlyArray<number>,
): ReadonlyArray<WorkTimePersonTotal> | null => {
  if (time.people === undefined) return null;
  if (added.length === 0) return time.people;
  const own = time.people.find((person) => person.mine);
  return [
    ...time.people.filter((person) => !person.mine),
    {
      person: own?.person ?? null,
      seconds: (own?.seconds ?? 0) + added.reduce((sum, seconds) => sum + seconds, 0),
      logs: (own?.logs ?? 0) + added.length,
      mine: true,
    },
  ].sort((left, right) => right.seconds - left.seconds);
};

/** How many work logs the item has as far as `people` counts them, else how many `time` lists. */
export const workTimeLogCount = (
  time: WorkTimeTracking,
  people: ReadonlyArray<WorkTimePersonTotal> | null,
): { readonly count: number; readonly more: boolean } =>
  people === null
    ? { count: time.logs.length, more: time.logsTruncated }
    : {
        count: people.reduce((sum, person) => sum + person.logs, 0),
        more: time.peopleLatest !== undefined,
      };
