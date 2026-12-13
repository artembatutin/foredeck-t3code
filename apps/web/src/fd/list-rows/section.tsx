import { ChevronRightIcon } from "lucide-react";
import { Fragment, type ReactNode, useId, useState } from "react";

import { cn } from "../../lib/utils";

/**
 * A section of an fd list page (Work's groups, Factory's sections): a heading a step above the
 * rows' text, starting at their glyph column, the count right after the label, then its rows.
 * A foldable section's heading is the fold; folded, its rows are not rendered.
 */
export function FdListSection({
  label,
  count,
  more = false,
  mark,
  secondary = [],
  fold,
  children,
}: {
  label: ReactNode;
  /** How many rows it holds; null while unknown. */
  count?: number | null;
  /** The count is of the rows loaded so far. */
  more?: boolean;
  /** Before the label. Give it to every section of a list or to none. */
  mark?: ReactNode;
  /** Quiet text after the count, each part after a "·". */
  secondary?: ReadonlyArray<string>;
  fold?: { readonly open: boolean; readonly onOpenChange: (open: boolean) => void };
  children: ReactNode;
}) {
  const headingId = useId();
  const bodyId = useId();
  const open = fold?.open ?? true;
  const heading = (
    <>
      {mark === undefined ? null : (
        <span className="flex w-4 shrink-0 justify-center text-muted-foreground">{mark}</span>
      )}
      <span>{label}</span>
      {/* Spaces between the parts, collapsed by the flex row, keep the heading's text and name
          "Needs you 3" rather than "Needs you3". */}
      {count === undefined || count === null ? null : " "}
      {count === undefined || count === null ? null : (
        <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
          {count}
          {more ? "+" : null}
        </span>
      )}
      {secondary.map((part) => (
        <Fragment key={part}>
          {" "}
          <span className="min-w-0 truncate font-normal text-muted-foreground">· {part}</span>
        </Fragment>
      ))}
    </>
  );
  return (
    <section className="space-y-1" aria-labelledby={headingId}>
      <h2
        id={headingId}
        className="flex min-w-0 flex-wrap items-center gap-x-1.5 px-3 font-medium text-foreground text-sm"
      >
        {fold === undefined ? (
          heading
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            onClick={() => fold.onOpenChange(!open)}
            className="group/fd-section flex min-w-0 cursor-pointer flex-wrap items-center gap-x-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {heading}
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground group-aria-expanded/fd-section:rotate-90"
            />
          </button>
        )}
      </h2>
      {open ? <div id={bodyId}>{children}</div> : null}
    </section>
  );
}

/**
 * The one disclosure of the fd pages: a chevron, then the summary in small muted text. Folded, its
 * content stays in the document, hidden, as a native `<details>` keeps it. Controlled with `open`,
 * or holding its own state from `defaultOpen`.
 */
export function FdFold({
  summary,
  open,
  defaultOpen = false,
  onOpenChange,
  inset = false,
  id,
  className,
  children,
}: {
  summary: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Puts the chevron in a list's glyph column, under its rows' glyphs. */
  inset?: boolean;
  /** The summary button's id, for links that jump to the fold. */
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  const bodyId = useId();
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const shown = open ?? ownOpen;
  const toggle = () => {
    if (open === undefined) setOwnOpen(!shown);
    onOpenChange?.(!shown);
  };
  return (
    <div data-fd-fold="" className={className}>
      <button
        type="button"
        id={id}
        aria-expanded={shown}
        aria-controls={bodyId}
        onClick={toggle}
        className={cn(
          "group/fd-fold flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm py-0.5 text-left text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          inset && "px-3",
        )}
      >
        <span className="flex w-4 shrink-0 justify-center">
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 group-aria-expanded/fd-fold:rotate-90"
          />
        </span>
        <span className="flex min-w-0 flex-1 items-center">{summary}</span>
      </button>
      <div id={bodyId} hidden={!shown}>
        {children}
      </div>
    </div>
  );
}
