import { workInsertMention, workMentionQuery } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkItemDetail, WorkPerson } from "@t3tools/contracts/fd/work-management";
import { useGT } from "gt-react";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Textarea } from "../../components/ui/textarea";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { workEnvironment } from "./state";

type TextareaProps = Omit<ComponentProps<typeof Textarea>, "value" | "onChange">;

/**
 * A comment textarea where typing `@` offers the source's people as you type, and choosing one
 * writes `@` and their name. A source that cannot search people offers nothing.
 */
export function WorkMentionTextarea({
  environmentId,
  item,
  value,
  onValueChange,
  onMention,
  onKeyDown,
  onBlur,
  ...props
}: TextareaProps & {
  readonly environmentId: EnvironmentId;
  readonly item: Pick<WorkItemDetail, "ref" | "capabilities">;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly onMention: (person: WorkPerson) => void;
}) {
  const gt = useGT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const typed = caret === null ? null : workMentionQuery(value, caret);
  const mention =
    item.capabilities.people && typed !== null && typed.start !== dismissed ? typed : null;
  const start = mention === null ? null : mention.start;
  const search = mention === null ? null : mention.query.trim();
  // The search settled for the `@` at `start`; one for an earlier `@` is never shown.
  const [debounced, setDebounced] = useState<{ start: number; query: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce timer for the people search
  useEffect(() => {
    if (start === null || search === null) return;
    const timer = window.setTimeout(() => setDebounced({ start, query: search }), 200);
    return () => window.clearTimeout(timer);
  }, [start, search]);
  const people = useEnvironmentQuery(
    mention !== null && debounced !== null && debounced.start === mention.start
      ? workEnvironment.people({
          environmentId,
          input: { sourceId: item.ref.sourceId, query: debounced.query, itemId: item.ref.itemId },
        })
      : null,
  );
  const offered = mention === null ? [] : (people.data?.people ?? []).slice(0, 8);
  const highlighted = Math.min(active, offered.length - 1);

  const box = () => wrapRef.current?.querySelector("textarea") ?? null;
  const track = (element: HTMLTextAreaElement) => {
    setCaret(element.selectionStart === element.selectionEnd ? element.selectionStart : null);
  };

  const choose = (person: WorkPerson) => {
    if (mention === null || caret === null) return;
    const next = workInsertMention(value, mention.start, caret, person);
    flushSync(() => {
      onValueChange(next.text);
      onMention(person);
      setCaret(next.caret);
      setActive(0);
    });
    const element = box();
    element?.focus();
    element?.setSelectionRange(next.caret, next.caret);
  };

  return (
    <div ref={wrapRef} className="relative">
      <Textarea
        {...props}
        value={value}
        aria-expanded={offered.length > 0}
        aria-autocomplete="list"
        onChange={(event) => {
          onValueChange(event.target.value);
          track(event.target);
          setActive(0);
        }}
        onSelect={(event) => track(event.currentTarget)}
        onBlur={(event) => {
          setCaret(null);
          onBlur?.(event);
        }}
        onKeyDown={(event) => {
          if (offered.length > 0) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive((highlighted + step + offered.length) % offered.length);
              return;
            }
            if (event.key === "Enter" || event.key === "Tab") {
              event.preventDefault();
              choose(offered[highlighted]!);
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setDismissed(mention?.start ?? null);
              return;
            }
          }
          onKeyDown?.(event);
        }}
      />
      {offered.length === 0 ? null : (
        <div
          role="listbox"
          aria-label={gt`Mention a person`}
          className="absolute inset-x-0 top-full z-50 mt-1 max-h-56 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          {offered.map((person, index) => (
            <div
              key={person.id}
              role="option"
              aria-selected={index === highlighted}
              className={cn(
                "cursor-default truncate rounded-sm px-2 py-1 text-sm",
                index === highlighted && "bg-accent text-accent-foreground",
              )}
              // Keeps the textarea focused, so its caret still marks the `@` being replaced.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(person)}
            >
              {person.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
