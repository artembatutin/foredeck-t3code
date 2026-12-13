import { parseWorkLabelFilter } from "@t3tools/client-runtime/fd/work-management";
import { useGT } from "gt-react";
import { CheckIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { consumeEditEscape } from "./editEscape";
import { type WorkLabelChoice, workLabelChoices } from "./labelChoices";

/**
 * Adds labels from those the source's loaded items carry, with their counts; an applied one is
 * listed first and picking it removes it. Where `canCreate`, the typed text, or each label of a
 * pasted comma-separated list, can be added as new. The picker stays open for the next label.
 */
export function WorkLabelPicker({
  carried,
  applied,
  canCreate,
  onAdd,
  onRemove,
}: {
  carried: ReadonlyMap<string, number>;
  applied: ReadonlyArray<string>;
  canCreate: boolean;
  onAdd: (labels: ReadonlyArray<string>) => void;
  onRemove: (label: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const choices = workLabelChoices({
    carried: [...carried.keys()],
    counts: carried,
    applied,
    query,
    create: canCreate,
  });
  const highlighted = Math.min(active, choices.length - 1);
  const changeQuery = (next: string) => {
    setQuery(next);
    setActive(0);
  };
  const close = () => {
    setOpen(false);
    changeQuery("");
  };
  const pick = (choice: WorkLabelChoice) => {
    changeQuery("");
    if (choice.kind === "create") onAdd(choice.labels);
    else if (choice.applied) onRemove(choice.label);
    else onAdd([choice.label]);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else close();
      }}
    >
      <PopoverTrigger render={<Button size="sm" variant="ghost" />}>
        <PlusIcon />
        {gt`Add label`}
      </PopoverTrigger>
      <PopoverPopup width="sm" align="start" padding="compact">
        <div className="space-y-2">
          <Input
            aria-label={gt`Find a label`}
            placeholder={canCreate ? gt`Find or create a label…` : gt`Find a label…`}
            value={query}
            size="sm"
            autoFocus
            onChange={(event) => changeQuery(event.target.value)}
            onPaste={(event) => {
              const pasted = parseWorkLabelFilter(event.clipboardData.getData("text"));
              if (!canCreate || pasted.length < 2) return;
              event.preventDefault();
              changeQuery("");
              const added = pasted.filter((label) => !applied.includes(label));
              if (added.length > 0) onAdd(added);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              // Closes the picker alone, not the panel or page around it.
              if (consumeEditEscape(event)) {
                close();
                return;
              }
              const count = choices.length;
              if (count === 0) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setActive((highlighted + step + count) % count);
              } else if (event.key === "Enter") {
                event.preventDefault();
                pick(choices[highlighted]!);
              }
            }}
          />
          <div className="max-h-56 overflow-y-auto">
            {choices.map((choice, index) => (
              <LabelRow
                key={choice.kind === "create" ? "\u0000create" : choice.label}
                choice={choice}
                active={index === highlighted}
                text={
                  choice.kind === "label"
                    ? choice.label
                    : choice.labels.length === 1
                      ? gt`Create “${{ label: choice.labels[0]! }}”`
                      : gt`Add “${{ labels: choice.labels.join(", ") }}”`
                }
                onHover={() => setActive(index)}
                onPick={() => pick(choice)}
              />
            ))}
            {choices.length === 0 ? (
              <p className="px-2 py-1.5 text-muted-foreground text-xs">
                {query.trim() === "" ? gt`No item has a label yet.` : gt`No label matches.`}
              </p>
            ) : null}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function LabelRow({
  choice,
  active,
  text,
  onHover,
  onPick,
}: {
  choice: WorkLabelChoice;
  active: boolean;
  text: string;
  onHover: () => void;
  onPick: () => void;
}) {
  const applied = choice.kind === "label" && choice.applied;
  return (
    <button
      type="button"
      aria-pressed={choice.kind === "label" ? applied : undefined}
      data-active={active ? true : undefined}
      className="flex min-h-6 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent data-active:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      // Keeps focus in the find field, so the next label is typed straight away.
      onMouseDown={(event) => event.preventDefault()}
      onMouseEnter={onHover}
      onClick={onPick}
    >
      {choice.kind === "create" ? <PlusIcon aria-hidden className="size-3.5 shrink-0" /> : null}
      <span className="min-w-0 flex-1 truncate">{text}</span>
      {choice.kind === "label" && choice.count !== undefined ? (
        <>
          {" "}
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {choice.count}
          </span>
        </>
      ) : null}
      {applied ? <CheckIcon aria-hidden className="size-4 shrink-0" /> : null}
    </button>
  );
}
