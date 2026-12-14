import type { MouseEvent, ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDateTimeTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";

/**
 * The row the fd list pages (Work, Factory) share, in the pull request list's geometry: a glyph
 * column, then two lines. The first holds the reference, the title, quiet signals after it and the
 * status at the right edge; the second holds what the row belongs to, with the time at the right.
 * Its one move and its menu sit in the `aside` columns beside it.
 */
export function FdListRow({
  glyph,
  reference,
  title,
  signals,
  status,
  meta,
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
  const row = (
    <Shell
      {...(linkedMeta ? {} : select)}
      className={cn(
        "@container/fd-row flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        linkedMeta && "relative",
        aside === undefined && (selected ? "bg-accent" : "hover:bg-accent/60"),
      )}
    >
      <span className="mt-0.75 flex w-4 shrink-0 justify-center self-start text-muted-foreground">
        {glyph}
      </span>
      {/* A narrow row gives the title its first line, signals and status the second and the meta
          its own last line, so no badge pushes its priority or place out. The title's zero basis
          keeps it from wrapping a line itself. */}
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5">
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
        <span aria-hidden className="hidden basis-full @max-[28rem]/fd-row:block" />
        {/* Signals that render nothing leave no gap before the status. */}
        {signals ? (
          <span className={cn("flex shrink-0 items-center gap-1 empty:hidden", overTitle)}>
            {signals}
          </span>
        ) : null}
        {status ? (
          <span
            className={cn(
              "ml-auto flex shrink-0 items-center gap-1.5 pl-2 @max-[28rem]/fd-row:ml-0 @max-[28rem]/fd-row:pl-0",
              overTitle,
            )}
          >
            {status}
          </span>
        ) : null}
        {meta || updatedAt ? (
          <span className="flex min-w-0 basis-full items-center gap-1.5 overflow-hidden text-2xs text-muted-foreground">
            <span className={cn("min-w-0 truncate", overTitle)}>{meta}</span>
            {updatedAt ? <FdRelativeTime at={updatedAt} className="ml-auto" /> : null}
          </span>
        ) : null}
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
        <div data-fd-row-blank="" className="min-w-0">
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
            className="flex min-w-0 @max-[28rem]/fd-list:empty:hidden"
          >
            {aside.move}
          </span>
          <span
            data-fd-row-aside-part="menu"
            data-fd-row-blank=""
            className="flex min-w-0 justify-end @max-[28rem]/fd-list:empty:hidden"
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
 * A list of rows drawn with `aside`, as a grid whose move and menu columns are each as wide as the
 * widest row's, so they line up down the list. A narrow list stacks each aside under its row's
 * text, aligned with the title. `presentation` leaves the list to an outer element that holds it.
 */
export function FdListRowGrid({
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
        className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-1.5 gap-y-0.5 @max-[28rem]/fd-list:grid-cols-1"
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

export { FdFold, FdListSection } from "./section";
export { CancelDeliveryDialog } from "./CancelDeliveryDialog";
export {
  FD_DIALOG_BUTTON_SIZE,
  FD_TONE_BADGE_VARIANT,
  FD_TONE_MARK,
  FdCard,
  FdDisclosureChevron,
  FdExternalLinkIcon,
  FdToneBadge,
  type FdTone,
} from "./kit";
