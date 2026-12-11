import { itemInView, type WorkView } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import { type WorkItemSummary, workItemRefString } from "@t3tools/contracts/fd/work-management";
import type { WorkAssigneeFilter } from "./WorkFilterMenu";

export interface WorkShownFilters {
  readonly view: WorkView;
  readonly term: string | undefined;
  readonly labels: ReadonlyArray<string>;
  readonly assignee: WorkAssigneeFilter | null;
  readonly types: ReadonlyArray<string>;
  readonly statusNames: ReadonlyArray<string>;
  readonly fixVersions: ReadonlyArray<string>;
}

const lower = (values: ReadonlyArray<string>) => values.map((value) => value.toLowerCase());

/**
 * Whether the list's view, search or filters leave out an item just created. Only what the item
 * itself shows counts: whose "me" is cannot be told here, so only an unassigned item misses it.
 */
export const workFiltersHide = (item: WorkItemSummary, filters: WorkShownFilters): boolean => {
  if (!itemInView(filters.view, item, [])) return true;
  const term = filters.term?.toLowerCase();
  if (term !== undefined && !`${item.key} ${item.title}`.toLowerCase().includes(term)) return true;
  const labels = lower(item.labels);
  if (lower(filters.labels).some((label) => !labels.includes(label))) return true;
  const assignee = filters.assignee;
  if (assignee?.kind === "person" && item.assignee?.id !== assignee.id) return true;
  if (assignee?.kind === "unassigned" && item.assignee !== null) return true;
  if (assignee?.kind === "me" && item.assignee === null) return true;
  const oneOf = (wanted: ReadonlyArray<string>, values: ReadonlyArray<string>) =>
    wanted.length > 0 && !values.some((value) => wanted.includes(value));
  if (oneOf(filters.types, item.nativeType === undefined ? [] : [item.nativeType.name])) {
    return true;
  }
  if (oneOf(filters.statusNames, item.nativeStatus === null ? [] : [item.nativeStatus.name])) {
    return true;
  }
  return oneOf(filters.fixVersions, item.fixVersions ?? []);
};

/** The card of the item just created, for the board to reveal, while its panel is the open one. */
export const workCreatedCard = (
  created: { readonly environmentId: EnvironmentId; readonly item: WorkItemSummary } | null,
  environmentId: EnvironmentId | null,
  openItem: string | undefined,
): string | undefined => {
  if (created === null || created.environmentId !== environmentId) return undefined;
  const key = workItemRefString(created.item.ref);
  return openItem === key ? key : undefined;
};
