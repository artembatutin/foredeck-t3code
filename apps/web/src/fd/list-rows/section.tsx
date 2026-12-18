import { T, Var } from "gt-react";
import { Fragment, type ReactNode, useId, useState } from "react";

import { cn } from "../../lib/utils";
import { useKeptState } from "../kept-place";
import { FdDisclosureChevron } from "./kit";

/**
 * A section of an fd list page (Work's groups, Factory's sections): a heading a step above the
 * rows' text, starting at their glyph column, the count right after the label, then its rows.
 * A foldable section's heading is the fold; folded, its rows are not rendered.
 */
export function FdListSection({
  label,
  count,
  more = false,
  of,
  mark,
  secondary = [],
  fold: controlled,
  defaultOpen,
  keptAs,
  action,
  children,
}: {
  label: ReactNode;
  /** How many rows it holds; null while unknown. */
  count?: number | null;
  /** The count is of the rows loaded so far. */
  more?: boolean;
  /** With `more`, the whole it is part of, such as "of 411", in place of the "+". */
  of?: string | undefined;
  /** Before the label. Give it to every section of a list or to none. */
  mark?: ReactNode;
  /** Quiet text after the count, each part after a "·". */
  secondary?: ReadonlyArray<string>;
  fold?: { readonly open: boolean; readonly onOpenChange: (open: boolean) => void } | undefined;
  /** Without `fold`: the section folds and holds its own state, starting from this. */
  defaultOpen?: boolean;
  /** Names the fold it holds itself, so the page comes back to it as it was left. */
  keptAs?: string | undefined;
  /** At the heading's right end, outside its fold's button. */
  action?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();
  const bodyId = useId();
  const [ownOpen, setOwnOpen] = useKeptState(keptAs, defaultOpen ?? true);
  const fold =
    controlled ??
    (defaultOpen === undefined ? undefined : { open: ownOpen, onOpenChange: setOwnOpen });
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
          {more ? (of === undefined ? "+" : ` ${of}`) : null}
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
  const title = (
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
          <FdDisclosureChevron open={open} />
        </button>
      )}
    </h2>
  );
  return (
    <section className="space-y-1" aria-labelledby={headingId}>
      {action == null ? (
        title
      ) : (
        <div className="flex min-w-0 items-center gap-2">
          {title}
          <div className="ml-auto shrink-0 pr-3">{action}</div>
        </div>
      )}
      {open ? <div id={bodyId}>{children}</div> : null}
    </section>
  );
}

/**
 * A long list cut at its first rows: the rows to draw, and the line under them that shows the rest
 * and takes them away again. Every fd list that is cut ends with this line; a group of its own kind
 * folds under its heading instead, with `FdListSection`'s `fold`.
 */
export function useFdListCut<Row>(
  rows: ReadonlyArray<Row>,
  limit: number,
  /** Names the list, so the page comes back to it showing as many rows as it was left with. */
  keptAs?: string,
): { readonly shown: ReadonlyArray<Row>; readonly cut: boolean; readonly more: ReactNode } {
  const [all, setAll] = useKeptState(keptAs, false);
  const hidden = rows.length - limit;
  if (hidden <= 0) return { shown: rows, cut: false, more: null };
  return {
    shown: all ? rows : rows.slice(0, limit),
    cut: !all,
    more: (
      <button
        type="button"
        data-fd-list-more=""
        aria-expanded={all}
        onClick={() => setAll(!all)}
        className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-left text-muted-foreground text-xs tabular-nums outline-none transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex w-4 shrink-0 justify-center">
          <FdDisclosureChevron open={all} className="text-current" />
        </span>
        {all ? (
          <T context="takes the rest of a long list away again">Show fewer</T>
        ) : (
          <T context="shows the rest of a long list">
            Show <Var>{hidden}</Var> more
          </T>
        )}
      </button>
    ),
  };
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
          <FdDisclosureChevron open={shown} className="text-current" />
        </span>
        <span className="flex min-w-0 flex-1 items-center">{summary}</span>
      </button>
      <div id={bodyId} hidden={!shown}>
        {children}
      </div>
    </div>
  );
}
