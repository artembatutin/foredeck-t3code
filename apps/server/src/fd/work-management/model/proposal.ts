/**
 * Rules over a proposal's entries that need no I/O: which dependencies are valid and the order a
 * create makes them in.
 */

/** Why a list's dependencies cannot stand, naming items by their 1-based position; else null. */
export const dependencyProblem = (
  after: ReadonlyArray<ReadonlyArray<number>>,
  label: (index: number) => string = (index) => `item ${index + 1}`,
): string | null => {
  for (const [index, positions] of after.entries()) {
    for (const position of positions) {
      if (!Number.isInteger(position) || position < 1 || position > after.length) {
        return `${capitalize(label(index))} comes after ${position}, but the list has ${after.length} items.`;
      }
      if (position === index + 1) return `${capitalize(label(index))} cannot come after itself.`;
    }
  }
  const cycle = findCycle(after.map((positions) => positions.map((position) => position - 1)));
  return cycle === null
    ? null
    : `The dependencies form a cycle: ${cycle.map((index) => label(index)).join(" comes after ")}.`;
};

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** One cycle as indices, the first repeated at the end, or null when there is none. */
const findCycle = (edges: ReadonlyArray<ReadonlyArray<number>>): ReadonlyArray<number> | null => {
  const state = new Array<"open" | "done" | undefined>(edges.length);
  const path: Array<number> = [];
  const visit = (index: number): ReadonlyArray<number> | null => {
    if (state[index] === "done") return null;
    if (state[index] === "open") return [...path.slice(path.indexOf(index)), index];
    state[index] = "open";
    path.push(index);
    for (const next of edges[index] ?? []) {
      const cycle = visit(next);
      if (cycle !== null) return cycle;
    }
    path.pop();
    state[index] = "done";
    return null;
  };
  for (const index of edges.keys()) {
    const cycle = visit(index);
    if (cycle !== null) return cycle;
  }
  return null;
};

/**
 * The entries in an order where each comes after everything it depends on, otherwise keeping the
 * list's order. Dependencies on ids not in the list are ignored; the list must have no cycle.
 */
export const dependencyOrder = <
  E extends { readonly id: string; readonly after: ReadonlyArray<string> },
>(
  entries: ReadonlyArray<E>,
): ReadonlyArray<E> => {
  const known = new Set(entries.map((entry) => entry.id));
  const placed = new Set<string>();
  const ordered: Array<E> = [];
  while (ordered.length < entries.length) {
    const next = entries.find(
      (entry) =>
        !placed.has(entry.id) && entry.after.every((id) => !known.has(id) || placed.has(id)),
    );
    // Only a cycle leaves nothing placeable; keep the rest in list order rather than loop.
    if (next === undefined) {
      ordered.push(...entries.filter((entry) => !placed.has(entry.id)));
      break;
    }
    placed.add(next.id);
    ordered.push(next);
  }
  return ordered;
};

/** A title a Work item accepts: nonblank and on one line. */
export const isItemTitle = (title: string): boolean =>
  title.trim().length > 0 && title.length <= 512 && !/[\r\n]/.test(title);
