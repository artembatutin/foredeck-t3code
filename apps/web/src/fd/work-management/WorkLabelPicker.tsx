import { parseWorkLabelFilter } from "@t3tools/client-runtime/fd/work-management";
import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { type WorkLabelChoice, workLabelChoices } from "./labelChoices";
import { WorkSearchPicker } from "./WorkSearchPicker";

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
  const choices = workLabelChoices({
    carried: [...carried.keys()],
    counts: carried,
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
      trigger={<Button size="sm" variant="ghost" />}
      triggerLabel={gt`Add label`}
      triggerContent={
        <>
          <PlusIcon />
          {gt`Add label`}
        </>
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
