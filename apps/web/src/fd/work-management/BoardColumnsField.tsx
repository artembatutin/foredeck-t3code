import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { WorkWorkflowStatus } from "@t3tools/contracts/fd/work-management";
import { T, useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon, PlusIcon, XIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { cn } from "../../lib/utils";
import { moveBoardColumn } from "./boardColumns";

/**
 * A source's board columns in board order: drag or step a row to move it, remove it to hide the
 * column, and add any status the board does not show. The source's form saves the order.
 */
export function BoardColumnsField({
  workflow,
  chosen,
  disabled,
  onChange,
}: {
  readonly workflow: ReadonlyArray<WorkWorkflowStatus>;
  readonly chosen: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onChange: (ids: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const byId = new Map(workflow.map((status) => [status.id, status]));
  const rows = chosen.flatMap((id) => {
    const status = byId.get(id);
    return status === undefined ? [] : [status];
  });
  const hidden = workflow.filter((status) => !chosen.includes(status.id));
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const move = (from: number, steps: number) => onChange(moveBoardColumn(chosen, from, steps));
  const handleDragEnd = (event: DragEndEvent) => {
    if (event.over === null || event.active.id === event.over.id) return;
    const from = chosen.indexOf(String(event.active.id));
    const to = chosen.indexOf(String(event.over.id));
    if (from !== -1 && to !== -1) move(from, to - from);
  };

  return (
    <fieldset className="space-y-1.5">
      <legend className="mb-1.5 text-muted-foreground text-xs">
        <T>Board columns</T>
      </legend>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={[...chosen]} strategy={verticalListSortingStrategy}>
          <ol
            aria-label={gt`Board columns, in board order`}
            className="divide-y divide-border/60 rounded-lg border border-border/60"
          >
            {rows.map((status, index) => (
              <BoardColumnRow
                key={status.id}
                status={status}
                position={index + 1}
                count={rows.length}
                disabled={disabled}
                onMove={(steps) => move(index, steps)}
                onRemove={() => onChange(chosen.filter((id) => id !== status.id))}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
      {hidden.length > 0 ? (
        <Menu>
          <MenuTrigger
            render={
              <Button size="xs" variant="ghost" disabled={disabled}>
                <PlusIcon />
                <T>Add column</T>
              </Button>
            }
          />
          <MenuPopup align="start" className="max-h-80">
            {hidden.map((status) => (
              <MenuItem key={status.id} onClick={() => onChange([...chosen, status.id])}>
                {status.name}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : null}
      <p className="text-muted-foreground/80 text-xs">
        <T>
          The board and its status filter follow this order. An item in a status not listed shows in
          the nearest column of the same kind, or under Other statuses.
        </T>
      </p>
    </fieldset>
  );
}

function BoardColumnRow({
  status,
  position,
  count,
  disabled,
  onMove,
  onRemove,
}: {
  readonly status: WorkWorkflowStatus;
  readonly position: number;
  readonly count: number;
  readonly disabled: boolean;
  readonly onMove: (steps: number) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const name = status.name;
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: status.id, disabled });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "grid grid-cols-[1.25rem_minmax(0,1fr)_auto_auto] items-center gap-x-2 py-1 ps-3 pe-1.5",
        isDragging && "relative z-10 rounded-lg bg-background shadow-md",
      )}
    >
      <span className="text-muted-foreground text-xs tabular-nums">{position}</span>
      <span className="truncate text-sm">{name}</span>
      <span
        ref={setActivatorNodeRef}
        {...listeners}
        aria-hidden
        className="flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/70 hover:text-foreground active:cursor-grabbing"
      >
        <GripVerticalIcon className="size-3.5" />
      </span>
      <span className="flex items-center gap-0.5">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={disabled || position === 1}
          aria-label={gt`Move the ${{ name }} column up`}
          onClick={() => onMove(-1)}
        >
          <ArrowUpIcon />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={disabled || position === count}
          aria-label={gt`Move the ${{ name }} column down`}
          onClick={() => onMove(1)}
        >
          <ArrowDownIcon />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={disabled || count === 1}
          aria-label={gt`Hide the ${{ name }} column`}
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      </span>
    </li>
  );
}
