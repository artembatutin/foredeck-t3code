import {
  formatCompactRelativeTime,
  formatRelativeTimeLabel,
} from "@t3tools/client-runtime/relative-time";
import { useMessages } from "gt-react";
import type { MouseEvent, ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatDateTimeTimestamp } from "../../timestampFormat";

/** A row that only opens something, such as a project: a button holding a glyph and two lines. */
export function FdListRow({
  glyph,
  title,
  signals,
  status,
  meta,
  onSelect,
}: {
  glyph: ReactNode;
  title: ReactNode;
  /** Right after the title. */
  signals?: ReactNode;
  /** Right end of the first line. */
  status?: ReactNode;
  /** The second line. */
  meta?: ReactNode;
  onSelect: (event: MouseEvent<HTMLElement>) => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className="relative block w-full min-w-0 cursor-pointer rounded-md py-2.5 pr-3 pl-9 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <span className="absolute top-2.5 left-3 mt-0.75 flex w-4 justify-center text-muted-foreground">
        {glyph}
      </span>
      <span className="@container/fd-row flex min-w-0 flex-col">
        {/* A narrow row gives the title its first line, then its signals and status. */}
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
          <span className="min-w-0 max-w-fit grow basis-0 truncate text-sm">{title}</span>
          <span aria-hidden className="hidden basis-full @max-[25rem]/fd-row:block" />
          {signals ? (
            <span className="flex shrink-0 items-center gap-1 empty:hidden">{signals}</span>
          ) : null}
          {status ? (
            <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 @max-[25rem]/fd-row:ml-0 @max-[25rem]/fd-row:pl-0">
              {status}
            </span>
          ) : null}
        </span>
        {meta ? (
          <span className="min-w-0 truncate text-2xs text-muted-foreground">{meta}</span>
        ) : null}
      </span>
    </button>
  );
}

/**
 * A relative time ("5m ago"), machine-readable through its `dateTime`, absolute on hover. `short`
 * leaves out "ago", for a column that holds nothing but times.
 */
export function FdRelativeTime({
  at,
  short = false,
  className,
}: {
  at: string;
  short?: boolean;
  className?: string;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const messages = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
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
        {short
          ? formatCompactRelativeTime(at, messages, nowMs)
          : formatRelativeTimeLabel(at, messages)}
      </TooltipTrigger>
      <TooltipPopup>{formatDateTimeTimestamp(at, timestampFormat)}</TooltipPopup>
    </Tooltip>
  );
}

export { FD_LIST_COLUMNS, type FdListColumn, FdListColumnsMenu, FdListTable } from "./columns";
export { FdItemRow, FdItemRowGrid } from "./item-row";
export { FdRowState } from "./row-state";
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
