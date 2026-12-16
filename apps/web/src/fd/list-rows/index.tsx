import type { CSSProperties, MouseEvent, ReactNode } from "react";

import { useFdListTable } from "./columns";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDateTimeTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";

/**
 * The row the fd list pages (Work, Factory) share: a glyph column, then the reference and title
 * on a line of their own, then the row's `cells`, each in its column down the page (or its `meta`
 * and time). Its one move and its menu sit in the `aside` columns beside it.
 */
export interface FdListRowCell {
  readonly id: string;
  /** Null leaves the column blank, which keeps the columns after it in place. */
  readonly content: ReactNode;
  readonly align?: "end";
}

export function FdListRow({
  glyph,
  reference,
  title,
  signals,
  status,
  meta,
  cells,
  metaBelow,
  updatedAt,
  selected = false,
  onSelect,
  onSelectPress,
  aside,
  linkedMeta = false,
  titleEditor,
}: {
  glyph: ReactNode;
  /** The item's key or id, set in the monospace the pull request numbers use. */
  reference?: ReactNode;
  title: ReactNode;
  /** Right after the title: labels and small state badges. */
  signals?: ReactNode;
  /** Right end of the first line: the status badge. */
  status?: ReactNode;
  /** Left of the second line: source, project, stage. */
  meta?: ReactNode;
  /**
   * In place of `meta` and the time, in an `FdListRowGrid`: the second line as a table's cells. A
   * narrow list wraps the cells that hold something instead.
   */
  cells?: ReadonlyArray<FdListRowCell> | undefined;
  /** A line under the second, such as why a delivery waits. */
  metaBelow?: ReactNode;
  updatedAt?: string | null | undefined;
  selected?: boolean;
  onSelect: (event: MouseEvent<HTMLElement>) => void;
  /** The press before `onSelect`'s click, for a row that tells a double-click from a click. */
  onSelectPress?: ((event: MouseEvent<HTMLElement>) => void) | undefined;
  /**
   * The row's one move and its menu at the right, outside the button, since a button cannot hold
   * another, top-aligned with the title line. The row then sits in an `FdListRowGrid`, where each
   * has its own column, one width down the list; a narrow list puts them under the text.
   */
  aside?: { move?: ReactNode; menu?: ReactNode };
  /**
   * The meta holds links, which a button cannot: the row is drawn as a block whose title is its
   * button, stretched over the whole row, and the meta's links sit above it.
   */
  linkedMeta?: boolean;
  /** With `linkedMeta`: shown in place of the title's button while the title is edited. */
  titleEditor?: ReactNode;
}) {
  const Shell = linkedMeta ? "div" : "button";
  // Over the title's stretched button: only links and buttons take the pointer, the rest opens.
  const overTitle =
    linkedMeta && "pointer-events-none relative z-10 [&_a,&_button]:pointer-events-auto";
  const select = {
    type: "button",
    "aria-current": selected ? ("true" as const) : undefined,
    onClick: onSelect,
    onMouseDown: onSelectPress,
  } as const;
  // In an `FdListRowGrid` the row's text spans the list's text columns as subgrids.
  const inGrid = aside !== undefined;
  const time = updatedAt ? <FdRelativeTime at={updatedAt} className="ml-auto" /> : null;
  const metaLine =
    cells === undefined ? (
      meta || updatedAt ? (
        <span className="col-span-full flex min-w-0 items-center gap-1.5 overflow-hidden text-2xs text-muted-foreground">
          <span className={cn("min-w-0 truncate", overTitle)}>{meta}</span>
          {time}
        </span>
      ) : null
    ) : (
      <span
        data-fd-row-cells=""
        className="col-span-full mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground @min-[48rem]/fd-list:grid @min-[48rem]/fd-list:grid-cols-[var(--fd-list-cells,repeat(6,minmax(0,1fr)))]"
      >
        {cells.map((cell) => (
          <span
            key={cell.id}
            data-fd-row-cell={cell.id}
            className={cn(
              // Wrapped, a blank cell takes no room; in its column it keeps the column's place.
              "flex min-w-0 max-w-full items-center empty:hidden @min-[48rem]/fd-list:empty:block",
              // Content that fits itself to its cell's width needs one: wrapped, a whole line.
              "has-data-fd-cell-fill:basis-full",
              cell.align === "end" &&
                "ml-auto @min-[48rem]/fd-list:ml-0 @min-[48rem]/fd-list:justify-end",
              overTitle,
            )}
          >
            {cell.content}
          </span>
        ))}
      </span>
    );
  const row = (
    <Shell
      {...(linkedMeta ? {} : select)}
      className={cn(
        "relative block w-full min-w-0 cursor-pointer rounded-md py-2.5 pr-3 pl-9 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        inGrid
          ? "col-span-full grid grid-cols-subgrid"
          : selected
            ? "bg-accent"
            : "hover:bg-accent/60",
      )}
    >
      <span className="absolute top-2.5 left-3 mt-0.75 flex w-4 justify-center text-muted-foreground">
        {glyph}
      </span>
      <span
        className={cn("min-w-0", inGrid ? "col-span-full grid grid-cols-subgrid" : "flex flex-col")}
      >
        {/* The row's own width, less the glyph's column, picks its first line's layout. */}
        <span className={cn("@container/fd-row col-span-full min-w-0")}>
          {/* A narrow row gives the title its first line, signals and status the second and the
              meta its own last line, so no badge pushes its priority or place out. The title's
              zero basis keeps it from wrapping a line itself. */}
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
            {reference ? (
              <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                {reference}
              </span>
            ) : null}
            {linkedMeta && titleEditor != null ? (
              <span className="min-w-0 grow basis-0">{titleEditor}</span>
            ) : linkedMeta ? (
              <button
                {...select}
                className="min-w-0 max-w-fit grow basis-0 cursor-pointer truncate text-left text-sm after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
              >
                {title}
              </button>
            ) : (
              <span className="min-w-0 max-w-fit grow basis-0 truncate text-sm">{title}</span>
            )}
            <span aria-hidden className="hidden basis-full @max-[25rem]/fd-row:block" />
            {/* Signals that render nothing leave no gap before the status. */}
            {signals ? (
              <span className={cn("flex shrink-0 items-center gap-1 empty:hidden", overTitle)}>
                {signals}
              </span>
            ) : null}
            {status ? (
              <span
                className={cn(
                  "ml-auto flex shrink-0 items-center gap-1.5 pl-2 @max-[25rem]/fd-row:ml-0 @max-[25rem]/fd-row:pl-0",
                  overTitle,
                )}
              >
                {status}
              </span>
            ) : null}
          </span>
        </span>
        {metaLine}
        {metaBelow == null ? null : (
          <span
            className={cn(
              "col-span-full mt-0.5 flex min-w-0 text-2xs text-muted-foreground",
              overTitle,
            )}
          >
            {metaBelow}
          </span>
        )}
      </span>
    </Shell>
  );
  if (aside !== undefined) {
    return (
      <div
        data-fd-row-aside-layout=""
        // The aside's blank space opens the item too; its controls keep their own clicks.
        onClick={(event) => {
          if (event.target instanceof HTMLElement && event.target.hasAttribute("data-fd-row-blank"))
            onSelect(event);
        }}
        data-fd-row-blank=""
        className={cn(
          "col-span-full grid min-w-0 grid-cols-subgrid rounded-md transition-colors",
          selected ? "bg-accent" : "hover:bg-accent/60",
        )}
      >
        <div
          data-fd-row-blank=""
          className="col-[1/-3] grid min-w-0 grid-cols-subgrid @max-[28rem]/fd-list:col-span-full"
        >
          {row}
        </div>
        <div
          data-fd-row-aside=""
          data-fd-row-blank=""
          className="col-span-2 grid grid-cols-subgrid items-center self-start pt-2 pr-3 @max-[28rem]/fd-list:col-span-full @max-[28rem]/fd-list:flex @max-[28rem]/fd-list:gap-1.5 @max-[28rem]/fd-list:pt-0 @max-[28rem]/fd-list:pb-2 @max-[28rem]/fd-list:pl-9"
        >
          <span
            data-fd-row-aside-part="move"
            data-fd-row-blank=""
            className="z-10 flex min-w-0 pl-1.5 @max-[28rem]/fd-list:pl-0 @max-[28rem]/fd-list:empty:hidden"
          >
            {aside.move}
          </span>
          <span
            data-fd-row-aside-part="menu"
            data-fd-row-blank=""
            className="z-10 flex min-w-0 justify-end pl-1.5 @max-[28rem]/fd-list:pl-0 @max-[28rem]/fd-list:empty:hidden"
          >
            {aside.menu}
          </span>
        </div>
      </div>
    );
  }
  return row;
}

/**
 * A list of rows drawn with `aside`, as a grid whose aside columns are each as wide as the widest
 * row's, so the rows' text, then their move and menu line up down the list. A narrow list stacks
 * each aside under its row's text, aligned with the title.
 * `presentation` leaves the list to an outer element that holds it.
 */
export function FdListRowGrid({
  role = "list",
  children,
}: {
  role?: "list" | "presentation";
  children: ReactNode;
}) {
  const table = useFdListTable();
  return (
    <div className="@container/fd-list">
      <div
        role={role}
        style={
          table === null ? undefined : ({ "--fd-list-cells": table.template } as CSSProperties)
        }
        className={cn(
          "grid grid-cols-[minmax(0,1fr)_auto_auto] @max-[28rem]/fd-list:grid-cols-1",
          table === null ? "gap-y-0.5" : "divide-y divide-border/60",
        )}
      >
        {children}
      </div>
    </div>
  );
}

/** A relative time ("5m ago"), machine-readable through its `dateTime`, absolute on hover. */
export function FdRelativeTime({ at, className }: { at: string; className?: string }) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time
            dateTime={at}
            className={cn("shrink-0 whitespace-nowrap tabular-nums", className)}
          />
        }
      >
        {formatRelativeTimeLabel(at)}
      </TooltipTrigger>
      <TooltipPopup>{formatDateTimeTimestamp(at, timestampFormat)}</TooltipPopup>
    </Tooltip>
  );
}

export {
  FD_LIST_COLUMNS,
  type FdListColumn,
  FdListColumnsMenu,
  FdListTable,
  useFdListTable,
} from "./columns";
export { FdFold, FdListSection, useFdListCut } from "./section";
export { CancelDeliveryDialog } from "./CancelDeliveryDialog";
export {
  FD_DIALOG_BUTTON_SIZE,
  FD_TONE_BADGE_VARIANT,
  FD_TONE_MARK,
  FdCard,
  FdDisclosureChevron,
  FdExternalLinkIcon,
  FdIconAction,
  FdToneBadge,
  type FdTone,
} from "./kit";
