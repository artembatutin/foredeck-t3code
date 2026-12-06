import type { ReactNode } from "react";

import { Skeleton } from "../../components/ui/skeleton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDateTimeTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";

/**
 * The row the fd list pages (Work, Factory) share, in the pull request list's geometry: a glyph
 * column, then two lines. The first holds the reference, the title, quiet signals after it and the
 * status at the right edge; the second holds what the row belongs to, with the time at the right.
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
  actions,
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
  onSelect: () => void;
  /** Controls beside the row, outside its button, since a button cannot hold another. */
  actions?: ReactNode;
}) {
  const row = (
    <button
      type="button"
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
      className={cn(
        "@container/fd-row flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
        selected ? "bg-accent" : "hover:bg-accent/60",
      )}
    >
      <span className="mt-0.75 flex w-4 shrink-0 justify-center self-start text-muted-foreground">
        {glyph}
      </span>
      {/* A narrow row gives the title its first line and moves signals and status to the second,
          before the meta text. The title's zero basis keeps it from wrapping a line itself. */}
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5">
        {reference ? (
          <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
            {reference}
          </span>
        ) : null}
        <span className="min-w-0 max-w-fit grow basis-0 truncate text-sm">{title}</span>
        <span aria-hidden className="hidden basis-full @max-[28rem]/fd-row:block" />
        {signals ? <span className="flex shrink-0 items-center gap-1">{signals}</span> : null}
        {status ? (
          <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 @max-[28rem]/fd-row:ml-0 @max-[28rem]/fd-row:pl-0">
            {status}
          </span>
        ) : null}
        {meta || updatedAt ? (
          <span className="flex min-w-0 basis-full items-center gap-1.5 overflow-hidden text-2xs text-muted-foreground @max-[28rem]/fd-row:grow @max-[28rem]/fd-row:basis-0">
            <span className="min-w-0 truncate">{meta}</span>
            {updatedAt ? <FdRelativeTime at={updatedAt} className="ml-auto" /> : null}
          </span>
        ) : null}
      </span>
    </button>
  );
  if (!actions) return row;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="min-w-0 flex-1">{row}</div>
      <div className="flex shrink-0 items-center gap-1.5 pr-3">{actions}</div>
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

/** The first load, drawn in the rows' own geometry so the list does not jump when it lands. */
export function FdListGhost({ rows = 4, label }: { rows?: number; label: string }) {
  return (
    <div className="space-y-0.5" aria-busy aria-label={label}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-start gap-2 px-3 py-2.5">
          <Skeleton className="mt-0.5 size-4" shape="pill" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className={cn("h-3.5", index % 2 === 0 ? "w-3/5" : "w-2/5")} />
            <Skeleton className="h-2.5 w-1/4" />
          </div>
        </div>
      ))}
    </div>
  );
}
