/** The form an estimate takes, as a refusal shows it. */
const ESTIMATE_FORM =
  "a Jira duration such as 4h, 1d 4h or 30m: weeks, days, hours and minutes, largest first";

const UNITS = ["w", "d", "h", "m"];

/** The sum of a duration's numbers, null when it is not each unit once, largest first. */
const durationTotal = (value: string): number | null => {
  const parts = value.trim().split(/\s+/);
  let last = -1;
  let total = 0;
  for (const part of parts) {
    const match = /^(\d{1,6})([wdhm])$/.exec(part);
    if (match === null) return null;
    const unit = UNITS.indexOf(match[2]!);
    if (unit <= last) return null;
    last = unit;
    total += Number(match[1]);
  }
  return total;
};

/** `4h`, `1d 4h`, `2w 30m`: each unit once, largest first, and not all zero. */
export const isWorkEstimate = (value: string): boolean => (durationTotal(value) ?? 0) > 0;

/** The one-line refusal of a duration not in the form; `label` names it, such as `The duration`. */
export const workDurationProblem = (value: string, label: string): string | null =>
  isWorkEstimate(value) ? null : `${label} "${value}" is not ${ESTIMATE_FORM}.`;

/** The one-line refusal of an estimate not in the form; `label` names it, such as `Item 2's`. */
export const workEstimateProblem = (estimate: string, label: string): string | null =>
  workDurationProblem(estimate, `${label} estimate`);

/**
 * The one-line refusal of a remaining estimate not in the form. Unlike an estimate it may be zero,
 * such as Jira's `0m` once all the time is logged.
 */
export const workRemainingProblem = (remaining: string): string | null =>
  durationTotal(remaining) === null
    ? `The remaining estimate "${remaining}" is not ${ESTIMATE_FORM}.`
    : null;
