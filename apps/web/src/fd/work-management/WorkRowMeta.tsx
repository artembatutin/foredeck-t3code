import type {
  WorkRowMetaPart,
  WorkShownPriority,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkPerson, WorkPriorityOption } from "@t3tools/contracts/fd/work-management";
import { useGT, useMessages } from "gt-react";
import { SignalIcon, UserPlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { WorkLabelPicker } from "./WorkLabelPicker";
import { WorkPriorityMark } from "./shared";
import {
  WorkAssigneePicker,
  type WorkFieldItem,
  type WorkFieldUpdate,
  workPriorityLabel,
  WorkPriorityMenu,
} from "./WorkItemFields";

/**
 * What a row's or card's meta may change in place, each only where the item's source can write it:
 * its priority through the panel's priority menu, its assignee through the panel's picker.
 */
export interface WorkRowMetaEdit {
  readonly environmentId: EnvironmentId;
  readonly item: WorkFieldItem;
  readonly priority: boolean;
  readonly assignee: {
    readonly searchable: boolean;
    readonly assignToMe: boolean;
    readonly suggestions: ReadonlyArray<WorkPerson>;
    /** Opened from elsewhere, such as the right-click menu's Find a person. */
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  } | null;
  /** The item's labels, changed through the panel's label picker; null where they cannot be. */
  readonly labels: {
    /** The labels the picker offers with their counts, read only while it is open. */
    readonly carried: () => ReadonlyMap<string, number>;
  } | null;
  readonly update: WorkFieldUpdate;
}

/**
 * A meta field that opens its menu: text like the rest of the line until hovered or focused. Its
 * pointer never reaches the row or card under it, so it neither opens the item nor drags the card.
 */
const CONTROL =
  "pointer-events-auto relative z-10 inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:text-foreground";

/** A field with nothing set, offered only while its row or card is hovered or holds focus. */
const UNSET =
  "flex min-w-0 items-center opacity-0 transition-opacity group-hover/work-item:opacity-100 group-focus-within/work-item:opacity-100 has-[[data-popup-open]]:opacity-100";

/**
 * The same offer on a card, where it takes no room until then: a card is too narrow to keep a
 * blank for it, and its labels would be cut short for nothing.
 */
const UNSET_FOLDED =
  "hidden min-w-0 items-center group-hover/work-item:flex group-focus-within/work-item:flex has-[[data-popup-open]]:flex";

const unset = (folded: boolean) => (folded ? UNSET_FOLDED : UNSET);

const stopPointer = (event: { stopPropagation: () => void }) => event.stopPropagation();

/** A field's name on a list row too narrow for names, where its mark stands for it. */
const NAME = "truncate @max-[56rem]/fd-list:sr-only";

/** The mark of a field with nothing set, shown only where its name is not. */
const UNSET_MARK = "hidden size-3.5 shrink-0 @max-[56rem]/fd-list:block";

type MetaParts = ReadonlyArray<WorkRowMetaPart>;

/**
 * The item's priority as quiet text with its mark: a property of the item, not something waiting
 * on you. Where it can be changed it opens the panel's priority menu, and an item without one
 * offers the menu while its row is hovered.
 */
export function WorkRowPriority({
  parts,
  scheme,
  edit,
  folded = false,
}: {
  parts: MetaParts;
  scheme: ReadonlyArray<WorkPriorityOption> | null;
  edit?: WorkRowMetaEdit | null | undefined;
  /** On a card: the offer of a priority takes no room until hovered, and comes last. */
  folded?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const part = parts.find((entry) => entry.kind === "priority");
  const priority: WorkShownPriority | null =
    part === undefined ? null : { level: part.priority, name: part.name };
  const editable = edit != null && edit.priority;
  if (priority === null && !editable) return null;
  const name = priority === null ? gt`No priority` : workPriorityLabel(priority, messages);
  const shown = (
    <>
      {priority === null ? (
        <SignalIcon aria-hidden className={UNSET_MARK} />
      ) : (
        <WorkPriorityMark priority={priority} scheme={scheme} className="size-3 shrink-0" />
      )}
      <span className={NAME}>{name}</span>
    </>
  );
  if (!editable) {
    return (
      <span data-row-priority="" className="flex min-w-0 items-center gap-1">
        {shown}
      </span>
    );
  }
  return (
    <span
      data-row-priority=""
      className={cn(
        "flex min-w-0 items-center",
        priority === null && [unset(folded), folded && "order-1"],
      )}
      onPointerDown={stopPointer}
    >
      <WorkPriorityMenu
        item={edit.item}
        priorities={scheme}
        update={edit.update}
        trigger={
          <button
            type="button"
            data-row-control="priority"
            className={CONTROL}
            aria-label={gt`Priority: ${{ priority: name }}`}
          />
        }
      >
        {shown}
      </WorkPriorityMenu>
    </span>
  );
}

/**
 * Who the item is assigned to. Where it can be changed it opens the panel's assignee picker, and
 * an item nobody has offers Unassigned while its row is hovered, so a quiet row stays quiet.
 */
export function WorkRowAssignee({
  parts,
  edit,
  folded = false,
}: {
  parts: MetaParts;
  edit?: WorkRowMetaEdit | null | undefined;
  /** On a card: the offer of an assignee takes no room until hovered. */
  folded?: boolean;
}) {
  const gt = useGT();
  const assignee = parts.flatMap((part) => (part.kind === "assignee" ? [part] : []))[0];
  const picker = edit?.assignee ?? null;
  if (edit == null || picker === null) {
    return assignee === undefined ? null : (
      <span data-row-meta-assignee="" className="flex min-w-0 items-center gap-1.5">
        <Initials name={assignee.text} />
        <span className={NAME}>{assignee.text}</span>
      </span>
    );
  }
  const unassigned = assignee === undefined;
  return (
    <span
      data-row-meta-assignee=""
      {...(unassigned ? { "data-row-unassigned": true } : {})}
      className={cn("flex min-w-0 items-center", unassigned && unset(folded))}
      onPointerDown={stopPointer}
    >
      <WorkAssigneePicker
        environmentId={edit.environmentId}
        item={edit.item}
        searchable={picker.searchable}
        assignToMe={picker.assignToMe}
        update={edit.update}
        suggestions={picker.suggestions}
        open={picker.open}
        onOpenChange={picker.onOpenChange}
        trigger={<button type="button" data-row-control="assignee" className={CONTROL} />}
        triggerContent={
          <>
            {assignee === undefined ? (
              <UserPlusIcon aria-hidden className={UNSET_MARK} />
            ) : (
              <Initials name={assignee.text} />
            )}
            <span className={NAME}>{assignee?.text ?? gt`Unassigned`}</span>
          </>
        }
      />
    </span>
  );
}

/** A person's mark before their name: their first letter in a small disc. */
function Initials({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-3xs text-foreground uppercase"
    >
      {name.trim().charAt(0)}
    </span>
  );
}

const CHIP = "truncate rounded-full border px-1.5 leading-4 text-2xs";

/**
 * The first labels as chips, the rest as a count that names them on hover: three on a card, two on
 * a list row, and one where the row is narrow.
 */
function LabelChips({ list, folded }: { list: ReadonlyArray<string>; folded: boolean }) {
  const shown = list.slice(0, folded ? 3 : 2);
  const more = (count: number, className: string) =>
    count === 0 ? null : (
      <Tooltip>
        <TooltipTrigger
          render={
            <span className={cn("pointer-events-auto shrink-0 text-2xs tabular-nums", className)} />
          }
        >
          +{count}
        </TooltipTrigger>
        <TooltipPopup>{list.slice(list.length - count).join(", ")}</TooltipPopup>
      </Tooltip>
    );
  const rest = list.length - shown.length;
  return (
    <span data-row-labels="" className="flex min-w-0 items-center gap-1">
      {shown.map((label, index) => (
        <span
          key={label}
          className={cn(CHIP, !folded && index > 0 && "@max-[56rem]/fd-list:hidden")}
        >
          {label}
        </span>
      ))}
      {folded || shown.length < 2 ? (
        more(rest, "")
      ) : (
        <>
          {more(rest, "@max-[56rem]/fd-list:hidden")}
          {more(rest + 1, "hidden @max-[56rem]/fd-list:inline")}
        </>
      )}
    </span>
  );
}

const TRUNCATED_META = new Set(["mention", "labels", "versions", "sentry"]);

/**
 * What the item carries beyond its fields: its labels (or the search's mention of it), versions,
 * source and Sentry facts, labels truncating first. Where the labels can be changed they open the
 * panel's label picker, and an item without any offers it while its row is hovered.
 */
export function WorkRowDetails({
  parts,
  labels,
  edit,
  folded = false,
}: {
  parts: MetaParts;
  /** The labels the item carries, which the picker shows as applied. */
  labels: ReadonlyArray<string>;
  edit?: WorkRowMetaEdit | null | undefined;
  /** On a card: the offer of a label takes no room until hovered. */
  folded?: boolean;
}) {
  const gt = useGT();
  const details = parts.flatMap((part) =>
    part.kind === "priority" || part.kind === "assignee" || part.kind === "place" ? [] : [part],
  );
  const editable = edit != null && edit.labels !== null;
  const labelled = details.some((part) => part.kind === "labels" || part.kind === "mention");
  if (details.length === 0 && !editable) return null;
  const picker = (content: ReactNode) =>
    edit == null || edit.labels === null ? null : (
      <span className="flex min-w-0 items-center" onPointerDown={stopPointer}>
        <WorkLabelPicker
          carried={edit.labels.carried}
          applied={labels}
          canCreate
          onAdd={(add) =>
            void edit.update(
              { labels: { add, remove: [] } },
              { labels: [...labels, ...add.filter((label) => !labels.includes(label))] },
            )
          }
          onRemove={(label) =>
            void edit.update(
              { labels: { add: [], remove: [label] } },
              { labels: labels.filter((entry) => entry !== label) },
            )
          }
          trigger={<button type="button" data-row-control="labels" className={CONTROL} />}
          triggerLabel={gt`Labels of ${{ key: edit.item.key }}`}
          triggerContent={content}
        />
      </span>
    );
  return (
    <span data-row-meta="" className="flex min-w-0 items-center gap-2">
      {details.map((part) => {
        const className = cn(TRUNCATED_META.has(part.kind) ? "truncate" : "shrink-0");
        if (part.kind === "labels" && part.list !== undefined) {
          const chips = <LabelChips list={part.list} folded={folded} />;
          return (
            <span key={part.kind} className="flex min-w-0">
              {editable ? picker(chips) : chips}
            </span>
          );
        }
        return part.title === undefined ? (
          <span key={part.kind} className={className}>
            {part.text}
          </span>
        ) : (
          <Tooltip key={part.kind}>
            {/* An editable row's or card's meta lets the pointer through to its opener; its
                tooltip still needs the hover. */}
            <TooltipTrigger render={<span className={cn(className, "pointer-events-auto")} />}>
              {part.text}
            </TooltipTrigger>
            <TooltipPopup>{part.title}</TooltipPopup>
          </Tooltip>
        );
      })}
      {editable && !labelled ? (
        <span data-row-unlabelled="" className={cn(unset(folded), "shrink-0")}>
          {picker(gt`Add label`)}
        </span>
      ) : null}
    </span>
  );
}

/** The item's place in a queue, or what it waits on, whole on hover. */
export function WorkRowPlace({ parts }: { parts: MetaParts }) {
  const place = parts.flatMap((part) => (part.kind === "place" ? [part] : []))[0];
  if (place === undefined) return null;
  const className = "min-w-0 truncate font-medium tabular-nums text-foreground";
  return place.title === undefined ? (
    <span data-row-place-text="" className={className}>
      {place.text}
    </span>
  ) : (
    <Tooltip>
      <TooltipTrigger
        render={<span data-row-place-text="" className={cn(className, "pointer-events-auto")} />}
      >
        {place.text}
      </TooltipTrigger>
      <TooltipPopup>{place.title}</TooltipPopup>
    </Tooltip>
  );
}
