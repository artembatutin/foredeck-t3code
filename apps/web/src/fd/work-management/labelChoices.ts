import { parseWorkLabelFilter } from "@t3tools/client-runtime/fd/work-management";
import type { WorkItemSummary, WorkSourceId } from "@t3tools/contracts/fd/work-management";

/** How many of `items` carry each label, by label; only one source's where `sourceId` is given. */
export const workLabelCounts = (
  items: ReadonlyArray<Pick<WorkItemSummary, "ref" | "labels">>,
  sourceId?: WorkSourceId,
): ReadonlyMap<string, number> => {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (sourceId !== undefined && item.ref.sourceId !== sourceId) continue;
    for (const label of new Set(item.labels)) counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return counts;
};

export type WorkLabelChoice =
  | {
      readonly kind: "label";
      readonly label: string;
      readonly applied: boolean;
      /** Items carrying it; absent where unknown. */
      readonly count: number | undefined;
    }
  /** Adds the typed text: one new label, or each of a comma-separated list. */
  | { readonly kind: "create"; readonly labels: ReadonlyArray<string> };

const matches = (query: string, label: string) =>
  label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());

/**
 * The rows of a label picker: applied labels first, then the carried ones by name, those the text
 * finds; then, where `create` allows, a row adding the text unless a listed label already is it.
 */
export const workLabelChoices = ({
  carried,
  counts,
  applied,
  query,
  create,
}: {
  carried: ReadonlyArray<string>;
  counts: ReadonlyMap<string, number> | null;
  applied: ReadonlyArray<string>;
  query: string;
  create: boolean;
}): ReadonlyArray<WorkLabelChoice> => {
  const typed = parseWorkLabelFilter(query);
  const known = [
    ...new Set([...applied, ...carried.filter((label) => !applied.includes(label)).toSorted()]),
  ];
  // A comma-separated list is a paste of labels to add, not a search.
  const rows: Array<WorkLabelChoice> =
    typed.length > 1
      ? []
      : known
          .filter((label) => matches(query, label))
          .map((label) => ({
            kind: "label",
            label,
            applied: applied.includes(label),
            count: counts === null ? undefined : (counts.get(label) ?? 0),
          }));
  const added = typed.filter((label) => !applied.includes(label));
  const offerCreate =
    create && added.length > 0 && (typed.length > 1 || !known.includes(typed[0]!));
  return offerCreate ? [...rows, { kind: "create", labels: added }] : rows;
};
