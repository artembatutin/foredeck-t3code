import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? "";

/**
 * One thing a review raised, as one compact line: its badge, where it points and the first line
 * of the reviewer's words. With `expanded` the line opens the whole text in place, and `children`
 * below it; without, it shows the text elsewhere through `onPress`. Reviewer words are plain
 * text, never Markdown or HTML.
 */
export function ReviewRow({
  badge,
  label,
  location,
  mark,
  text,
  leading,
  trailing,
  state,
  current = false,
  dimmed = false,
  struck = false,
  expanded,
  onPress,
  children,
}: {
  readonly badge?: ReactNode;
  readonly label?: ReactNode;
  readonly location?: ReactNode;
  /** A small mark after the location, such as a changed-line warning. */
  readonly mark?: ReactNode;
  readonly text: string;
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly state?: string;
  readonly current?: boolean;
  readonly dimmed?: boolean;
  readonly struck?: boolean;
  readonly expanded?: boolean;
  readonly onPress: () => void;
  readonly children?: ReactNode;
}) {
  const open = expanded === true;
  return (
    <li
      data-review-row=""
      data-state={state}
      className={cn(
        "min-w-0 rounded-md px-1.5 text-xs",
        current && "bg-accent text-accent-foreground",
        dimmed && "opacity-50",
      )}
    >
      <div className={cn("flex min-h-7 min-w-0 gap-2", open ? "items-start py-1" : "items-center")}>
        {leading}
        {badge}
        {label !== undefined ? <span className="shrink-0 font-medium">{label}</span> : null}
        {location !== undefined ? (
          <span
            className={cn(
              "font-mono text-muted-foreground",
              open ? "min-w-0 max-w-[60%] shrink break-all" : "max-w-48 shrink-0 truncate",
            )}
          >
            {location}
          </span>
        ) : null}
        {mark}
        <button
          type="button"
          className={cn(
            "min-w-0 flex-1 rounded-sm text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            open ? "whitespace-pre-wrap break-words" : "truncate",
            struck && "line-through",
          )}
          aria-expanded={expanded}
          aria-current={current ? "true" : undefined}
          onClick={onPress}
        >
          {open ? text : firstLine(text)}
        </button>
        {trailing}
      </div>
      {open && children !== undefined ? (
        <div className="flex min-w-0 flex-col gap-1 pb-2 text-muted-foreground">{children}</div>
      ) : null}
    </li>
  );
}

/** What the reviewer could not check, titled and drawn the same in every review card. */
export function NotVerifiedList({ items }: { readonly items: ReadonlyArray<string> }) {
  const gt = useGT();
  if (items.length === 0) return null;
  return (
    <div className="text-muted-foreground text-xs">
      <span className="font-medium">{gt`Not verified`}</span>
      <ul className="list-disc pl-4" aria-label={gt`Not verified`}>
        {items.map((text) => (
          <li key={text} className="whitespace-pre-wrap break-words">
            {text}
          </li>
        ))}
      </ul>
    </div>
  );
}
