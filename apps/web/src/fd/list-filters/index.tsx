import { T, useGT } from "gt-react";
import { ChevronDownIcon, SearchIcon, XIcon } from "lucide-react";
import type { ReactNode, RefObject } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { cn } from "../../lib/utils";

export interface FdFilterChip {
  readonly key: string;
  /** The filter in words, such as "Label: bug". */
  readonly text: string;
  readonly mark?: ReactNode;
  /** Opens the filter where it is chosen. */
  readonly onOpen?: (() => void) | undefined;
  readonly onRemove: () => void;
}

/**
 * What narrows a list, under its toolbar: a chip per filter, each with its own way out, then Clear
 * filters. Nothing while the list is whole.
 */
export function FdFilterChips({
  chips,
  onClear,
}: {
  chips: ReadonlyArray<FdFilterChip>;
  /** Null while something else on the page offers it, as an empty result does. */
  onClear: (() => void) | null;
}) {
  const gt = useGT();
  if (chips.length === 0 && onClear === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-1" data-fd-filters="">
      {chips.length === 0 ? null : (
        <ul className="flex flex-wrap items-center gap-1" aria-label={gt`Applied filters`}>
          {chips.map((chip) => (
            <li key={chip.key}>
              <Badge variant="secondary" size="control">
                {chip.mark}
                {chip.onOpen === undefined ? (
                  <span className="max-w-64 truncate">{chip.text}</span>
                ) : (
                  <button
                    type="button"
                    className="flex cursor-pointer items-center gap-0.5 rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={chip.onOpen}
                  >
                    {chip.text}
                    <ChevronDownIcon aria-hidden className="opacity-70" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={gt`Remove filter ${{ filter: chip.text }}`}
                  className="flex cursor-pointer items-center rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={chip.onRemove}
                >
                  <XIcon aria-hidden />
                </button>
              </Badge>
            </li>
          ))}
        </ul>
      )}
      {onClear === null ? null : <FdClearFilters size="xs" variant="ghost" onClick={onClear} />}
    </div>
  );
}

/** The one button that makes a list whole again, the same under the toolbar and in an empty result. */
export function FdClearFilters({
  onClick,
  searchOnly = false,
  size = "sm",
  variant = "outline",
}: {
  onClick: () => void;
  /** Only a search narrows the list. */
  searchOnly?: boolean;
  size?: "xs" | "sm";
  variant?: "ghost" | "outline";
}) {
  return (
    <Button size={size} variant={variant} onClick={onClick}>
      <XIcon aria-hidden />
      {searchOnly ? <T>Clear search</T> : <T>Clear filters</T>}
    </Button>
  );
}

/** A list's search, the widest part of its toolbar. */
export function FdListSearch({
  ref,
  label,
  value,
  onChange,
  onBlur,
  className,
}: {
  ref?: RefObject<HTMLInputElement | null>;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  className?: string;
}) {
  const gt = useGT();
  return (
    <InputGroup className={cn("min-w-0 flex-1", className)}>
      <InputGroupAddon>
        <SearchIcon aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        {...(ref === undefined ? {} : { ref })}
        aria-label={label}
        placeholder={gt`Search by title, key or label`}
        type="search"
        size="sm"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
    </InputGroup>
  );
}
