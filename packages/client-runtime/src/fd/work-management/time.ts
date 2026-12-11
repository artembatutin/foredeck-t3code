import type { WorkTimeTracking } from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";

/**
 * How much of an item's time is logged, from 0 to 1: what was spent against what was spent and
 * what is left, or against the estimate while nothing is left to read. Null with nothing to show.
 */
export const workTimeProgress = (time: WorkTimeTracking): number | null => {
  const spent = time.timeSpentSeconds ?? 0;
  const whole =
    time.remainingSeconds !== null
      ? spent + time.remainingSeconds
      : (time.originalEstimateSeconds ?? 0);
  if (whole <= 0) return spent > 0 ? 1 : null;
  return Math.min(1, spent / whole);
};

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
