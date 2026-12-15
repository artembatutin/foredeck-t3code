import { parseWorkLabelFilter } from "@t3tools/client-runtime/fd/work-management";
import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";

import { Button } from "../../components/ui/button";
import { type WorkLabelChoice, workLabelChoices } from "./labelChoices";
import { WorkSearchPicker } from "./WorkSearchPicker";

const NO_LABELS: ReadonlyMap<string, number> = new Map();

/**
 * Adds labels from those the source's loaded items carry, with their counts; an applied one is
 * listed first and picking it removes it. Where `canCreate`, the typed text, or each label of a
 * pasted comma-separated list, can be added as new from the create row. The picker stays open
 * for the next label.
 */
export function WorkLabelPicker({
  carried,
  applied,
  canCreate,
  onAdd,
  onRemove,
  trigger,
  triggerLabel,
  triggerContent,
}: {
  /** The labels offered with their counts; a function is read only while the picker is open. */
  carried: ReadonlyMap<string, number> | (() => ReadonlyMap<string, number>);
  applied: ReadonlyArray<string>;
  canCreate: boolean;
  onAdd: (labels: ReadonlyArray<string>) => void;
  onRemove: (label: string) => void;
  /** In place of the Add label button, such as a row's labels. */
  trigger?: ReactElement | undefined;
  triggerLabel?: string | undefined;
  triggerContent?: ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const counts = typeof carried === "function" ? (open ? carried() : NO_LABELS) : carried;
  const choices = workLabelChoices({
    carried: [...counts.keys()],
    counts,
    applied,
    query,
    create: canCreate,
  });
  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const rows = choices.map((choice) =>
    choice.kind === "create"
      ? {
          key: "\u0000create",
          label:
            choice.labels.length === 1
              ? gt`Create “${{ label: choice.labels[0]! }}”`
              : gt`Add “${{ labels: choice.labels.join(", ") }}”`,
          create: true,
          choice,
        }
      : {
          key: choice.label,
          label: choice.label,
          chosen: choice.applied,
          detail: choice.count,
          choice,
        },
  );
  const pick = (choice: WorkLabelChoice) => {
    setQuery("");
    if (choice.kind === "create") onAdd(choice.labels);
    else if (choice.applied) onRemove(choice.label);
    else onAdd([choice.label]);
  };
  return (
    <WorkSearchPicker
      trigger={trigger ?? <Button size="sm" variant="ghost" />}
      triggerLabel={triggerLabel ?? gt`Add label`}
      triggerContent={
        triggerContent ?? (
          <>
            <PlusIcon />
            {gt`Add label`}
          </>
        )
      }
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      stayOpen
      rows={rows}
      query={query}
      onQueryChange={setQuery}
      onPick={(row) => pick(row.choice)}
      inputLabel={gt`Find a label`}
      placeholder={canCreate ? gt`Find or create a label…` : gt`Find a label…`}
      empty={query.trim() === "" ? gt`No item has a label yet.` : gt`No label matches.`}
      onPaste={(event) => {
        const pasted = parseWorkLabelFilter(event.clipboardData.getData("text"));
        if (!canCreate || pasted.length < 2) return;
        event.preventDefault();
        setQuery("");
        const added = pasted.filter((label) => !applied.includes(label));
        if (added.length > 0) onAdd(added);
      }}
    />
  );
}
