import {
  workInsertMention,
  workMentionQuery,
  workPeopleRanked,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkItemDetail,
  WorkPerson,
  WorkPersonOption,
} from "@t3tools/contracts/fd/work-management";
import { useGT } from "gt-react";
import { type ComponentProps, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Textarea } from "../../components/ui/textarea";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { workEnvironment } from "./state";

type TextareaProps = Omit<ComponentProps<typeof Textarea>, "value" | "onChange">;

/**
 * A comment textarea where typing `@` offers the source's people as you type, and choosing one
 * writes `@` and their name. A source that cannot search people offers nothing. The picker opens
 * below the box, pushing what follows down, or above it where there is less room below.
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
  const listRef = useRef<HTMLDivElement>(null);
  const [above, setAbove] = useState(false);
  const [caret, setCaret] = useState<number | null>(null);
  // The `@` closed by a pick or Escape stays closed only while the text it had is still there.
  const [dismissed, setDismissed] = useState<{ start: number; text: string } | null>(null);
  const [active, setActive] = useState(0);
  const typed = caret === null ? null : workMentionQuery(value, caret);
  const mention =
    item.capabilities.people &&
    typed !== null &&
    !(typed.start === dismissed?.start && value.startsWith(dismissed.text, typed.start))
      ? typed
      : null;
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
  const offered =
    mention === null || debounced === null
      ? []
      : workPeopleRanked(people.data?.people ?? [], debounced.query).slice(0, 8);
  const highlighted = Math.min(active, offered.length - 1);

  const box = () => wrapRef.current?.querySelector("textarea") ?? null;
  const track = (element: HTMLTextAreaElement) => {
    setCaret(element.selectionStart === element.selectionEnd ? element.selectionStart : null);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the open picker against the room under the box
  useLayoutEffect(() => {
    const list = listRef.current;
    const element = wrapRef.current?.querySelector("textarea") ?? null;
    if (offered.length === 0 || list === null || element === null) return;
    const room = window.innerHeight - element.getBoundingClientRect().bottom;
    setAbove(room < list.offsetHeight);
  }, [offered.length]);

  const choose = (option: WorkPersonOption) => {
    if (mention === null || caret === null) return;
    const person: WorkPerson = { id: option.id, label: option.label };
    const next = workInsertMention(value, mention.start, caret, person);
    flushSync(() => {
      onValueChange(next.text);
      onMention(person);
      setCaret(next.caret);
      setActive(0);
      // The inserted name still reads as an `@` query; keep it closed until another `@`.
      setDismissed({ start: mention.start, text: `@${person.label}` });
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
          // Cmd/Ctrl+Enter is the send shortcut, so it never picks.
          const send = event.key === "Enter" && (event.metaKey || event.ctrlKey);
          if (offered.length > 0 && !send) {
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
              setDismissed(
                mention === null ? null : { start: mention.start, text: `@${mention.query}` },
              );
              return;
            }
          }
          onKeyDown?.(event);
        }}
      />
      {offered.length === 0 ? null : (
        <div
          ref={listRef}
          role="listbox"
          aria-label={gt`Mention a person`}
          className={cn(
            // The Combobox popup's look, so this list reads as the same picker as the others.
            "dropdown-glass max-h-56 overflow-y-auto rounded-lg p-1 text-foreground shadow-lg",
            above ? "absolute inset-x-0 bottom-full z-50 mb-1" : "mt-1",
          )}
        >
          {offered.map((person, index) => (
            <div
              key={person.id}
              role="option"
              aria-selected={index === highlighted}
              className={cn(
                "flex min-h-7 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-sm",
                index === highlighted && "bg-foreground/[0.09] text-accent-foreground",
              )}
              // Keeps the textarea focused, so its caret still marks the `@` being replaced.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(person)}
            >
              {person.avatarUrl === undefined ? null : (
                <img
                  src={person.avatarUrl}
                  alt=""
                  className="size-5 shrink-0 rounded-full"
                  // A picture the browser cannot load, such as a sign-in-only one, leaves no gap.
                  onError={(event) => {
                    event.currentTarget.hidden = true;
                  }}
                />
              )}
              <span className="min-w-0 truncate">{person.label}</span>
              {person.detail === undefined ? null : (
                <span className="min-w-0 shrink-[3] truncate text-muted-foreground text-xs">
                  {person.detail}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
