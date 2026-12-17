import type { MouseEvent, ReactNode } from "react";

import { cn } from "../../lib/utils";
import { type FdListColumn, useFdListTable } from "./columns";

/**
 * Each column's width by the list's: names and a full set of labels from 56rem, marks and one
 * label from 44rem, no labels under that and no project under 30rem. Widths are fixed but for the
 * state and the labels, so a column starts at one place down the page.
 */
const COLUMN: Record<FdListColumn, string> = {
  delivery: "min-w-0 flex-1 @min-[56rem]/fd-list:flex-[0_1_22rem]",
  project: "hidden w-24 shrink-0 @min-[30rem]/fd-list:flex",
  priority: "w-4 shrink-0 @min-[56rem]/fd-list:w-22",
  assignee: "w-4 shrink-0 @min-[56rem]/fd-list:w-34",
  labels:
    "hidden w-28 shrink-0 @min-[44rem]/fd-list:flex @min-[56rem]/fd-list:w-auto @min-[56rem]/fd-list:min-w-0 @min-[56rem]/fd-list:flex-1",
  updated: "ml-auto w-13 shrink-0 justify-end",
};

/**
 * The item row Work and Factory share, two lines of one height at every width: a mark, the key and
 * the title, then the page's columns, with the row's one move and its menu at the right. The
 * title's button is stretched over the row, so a click anywhere opens it; the controls sit above.
 */
export function FdItemRow({
  glyph,
  reference,
  title,
  signals,
  cells,
  move,
  menu,
  selected = false,
  onSelect,
  onSelectPress,
  titleEditor,
}: {
  glyph: ReactNode;
  /** The item's key, in the monospace the pull request numbers use. */
  reference?: ReactNode;
  title: ReactNode;
  /** Right after the title: small marks. */
  signals?: ReactNode;
  /** What each column says; one left out keeps its place, blank. */
  cells: Partial<Record<FdListColumn, ReactNode>>;
  /** The row's one button. */
  move?: ReactNode;
  menu?: ReactNode;
  selected?: boolean;
  onSelect: (event: MouseEvent<HTMLElement>) => void;
  /** The press before `onSelect`'s click, for a row that tells a double-click from a click. */
  onSelectPress?: ((event: MouseEvent<HTMLElement>) => void) | undefined;
  /** In place of the title while it is edited. */
  titleEditor?: ReactNode;
}) {
  const columns = useFdListTable();
  const above = "pointer-events-none z-10 [&_a,&_button]:pointer-events-auto";
  return (
    <div
      data-fd-item-row=""
      className={cn(
        "relative col-span-full grid h-13.75 min-w-0 grid-cols-subgrid items-center rounded-md transition-colors",
        selected ? "bg-accent" : "hover:bg-accent/60",
      )}
    >
      <div className="flex min-w-0 gap-3 pl-3">
        <span
          className={cn(
            "relative flex h-5 w-4 shrink-0 items-center justify-center text-muted-foreground",
            above,
          )}
        >
          {glyph}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex h-5 min-w-0 items-center gap-1.5">
            {reference == null ? null : (
              <span className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums">
                {reference}
              </span>
            )}
            {titleEditor == null ? (
              <button
                type="button"
                data-fd-row-open=""
                aria-current={selected ? "true" : undefined}
                onClick={onSelect}
                onMouseDown={onSelectPress}
                className="min-w-0 cursor-pointer truncate text-left text-sm after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
              >
                {title}
              </button>
            ) : (
              <span className="relative z-10 min-w-0 flex-1">{titleEditor}</span>
            )}
            {signals == null ? null : (
              <span className={cn("relative flex shrink-0 items-center gap-1 empty:hidden", above)}>
                {signals}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex h-4.5 min-w-0 items-center gap-2.5 text-muted-foreground text-xs @min-[56rem]/fd-list:gap-3">
            {columns.map((column) => (
              <span
                key={column}
                data-fd-row-cell={column}
                className={cn(
                  "relative flex h-full items-center overflow-hidden",
                  COLUMN[column],
                  above,
                )}
              >
                {cells[column]}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div
        data-fd-row-aside=""
        className={cn("relative col-span-2 grid grid-cols-subgrid items-center pr-3", above)}
      >
        <span data-fd-row-aside-part="move" className="flex justify-end pl-3">
          {move}
        </span>
        <span data-fd-row-aside-part="menu" className="flex justify-end pl-1">
          {menu}
        </span>
      </div>
    </div>
  );
}

/**
 * A list of `FdItemRow`s. Their moves share a column, kept wide enough for most buttons where
 * there is room, so the times before it line up from one section to the next.
 * `presentation` leaves the list to an outer element that holds it.
 */
export function FdItemRowGrid({
  role = "list",
  children,
}: {
  role?: "list" | "presentation";
  children: ReactNode;
}) {
  return (
    <div className="@container/fd-list">
      <div
        role={role}
        className="grid grid-cols-[minmax(0,1fr)_auto_auto] divide-y divide-border/60 @min-[44rem]/fd-list:grid-cols-[minmax(0,1fr)_minmax(6rem,auto)_auto]"
      >
        {children}
      </div>
    </div>
  );
}
