import type { WorkManagementSupport } from "@t3tools/contracts/fd/work-management";

import type { WorkListGroup } from "./model.ts";

/** Whether a server answers `work.items.open`; an older one refuses it, so nothing is counted. */
export const workOpenItemsSupported = (support: WorkManagementSupport | undefined): boolean =>
  support?.features.has("items.open") === true;

/** The projects page's three counts of a project's open items. */
export interface WorkProjectCounts {
  readonly needsYou: number;
  readonly inProgress: number;
  readonly toDo: number;
}

/** Counted from the groups the list puts each item under; To do holds Queued and Not started. */
export const workProjectCounts = (groups: Iterable<WorkListGroup>): WorkProjectCounts => {
  let needsYou = 0;
  let inProgress = 0;
  let toDo = 0;
  for (const group of groups) {
    if (group === "needs-you") needsYou += 1;
    else if (group === "in-progress") inProgress += 1;
    else if (group === "queued" || group === "not-started") toDo += 1;
  }
  return { needsYou, inProgress, toDo };
};
