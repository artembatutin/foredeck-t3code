import {
  beginWorkRelationshipDraft,
  workItemPriority,
  type WorkShownPriority,
  type WorkRelationshipDraft,
  type WorkRelationshipField,
  workRelationshipPatch,
  workRelationshipText,
  type WorkWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  WorkItemDetail,
  WorkItemField,
  WorkItemId,
  WorkItemPatch,
  WorkItemSummary,
  WorkPerson,
  WorkPriority,
  WorkPriorityOption,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { type ReactElement, type ReactNode, useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../../components/ui/menu";
import { useEnvironmentQuery } from "../../state/query";
import { consumeEditEscape, useEditOpener } from "./editEscape";
import { WorkPriorityMark } from "./shared";
import { workEnvironment } from "./state";
import { type WorkPickerRow, WorkSearchPicker } from "./WorkSearchPicker";

/** The one wording of each priority, shared by the menu, its button, the read-only badge and rows. */
const PRIORITY_LABELS: Record<WorkPriority | "none", string | Msg> = {
  high: msg({ context: "work item priority" })`High`,
  medium: msg({ context: "work item priority" })`Medium`,
  low: msg({ context: "work item priority" })`Low`,
  none: msg("No priority"),
};

/** A priority's name as it shows: the tracker's own, else Work's wording of its level. */
export const workPriorityLabel = (
  priority: WorkShownPriority,
  messages: (label: string | Msg) => string,
): string => priority.name ?? messages(PRIORITY_LABELS[priority.level ?? "none"]);

const PRIORITIES = (["high", "medium", "low", "none"] as const).map((value) => ({
  value,
  label: PRIORITY_LABELS[value],
}));

/**
 * The picker's choices: the source's own priorities in its scheme's order where it has one, each
 * written by its id, else Work's levels. No priority comes last either way.
 */
export const workPriorityChoices = (
  scheme: ReadonlyArray<WorkPriorityOption> | null | undefined,
): ReadonlyArray<{
  readonly value: string;
  readonly priority: WorkShownPriority;
  readonly patch: Pick<FieldPatch, "priority" | "nativePriority">;
}> =>
  scheme && scheme.length > 0
    ? [
        ...scheme.map((option) => ({
          value: option.id,
          priority: { level: option.level, name: option.name },
          patch: { nativePriority: option.id },
        })),
        { value: "none", priority: { level: null }, patch: { nativePriority: null } },
      ]
    : PRIORITIES.map((entry) => ({
        value: entry.value,
        priority: { level: entry.value === "none" ? null : entry.value },
        patch: { priority: entry.value === "none" ? null : entry.value },
      }));

type FieldPatch = Omit<WorkItemPatch, "ref">;

/**
 * What a field write will show once it lands, for a surface that shows it before then: the
 * priority as its level and native priority, the person assigned.
 */
export interface WorkFieldShown {
  readonly priority?: { readonly level: WorkPriority | null; readonly name?: string | undefined };
  readonly nativePriority?: { readonly id: string; readonly name: string } | null;
  readonly assignee?: WorkPerson | null;
  readonly labels?: ReadonlyArray<string>;
}

/** Writes a field; `shown` is what the item shows once the write lands. */
export type WorkFieldUpdate = (
  patch: FieldPatch,
  shown: WorkFieldShown,
) => Promise<WorkWriteOutcome<unknown>>;

/** What the priority and assignee controls read of an item: its list row has all of it. */
export type WorkFieldItem = Pick<
  WorkItemSummary,
  "ref" | "key" | "priority" | "nativePriority" | "assignee"
>;

/** The choice an item's priority is now, by the value the menu writes it as. */
const currentPriorityValue = (
  choices: ReturnType<typeof workPriorityChoices>,
  item: WorkFieldItem,
): string =>
  choices.find((choice) =>
    "nativePriority" in choice.patch
      ? (choice.patch.nativePriority ?? null) === (item.nativePriority?.id ?? null)
      : (choice.patch.priority ?? null) === item.priority,
  )?.value ?? "none";

/**
 * The priority menu's choices, each with its mark, the current one checked. Drawn in the panel's
 * menu, a row's and a card's, and a row's right-click menu.
 */
export function WorkPriorityItems({
  item,
  priorities,
  update,
}: {
  item: WorkFieldItem;
  priorities: ReadonlyArray<WorkPriorityOption> | null | undefined;
  update: WorkFieldUpdate;
}) {
  const messages = useMessages();
  const choices = workPriorityChoices(priorities);
  const currentValue = currentPriorityValue(choices, item);
  return (
    <MenuRadioGroup
      value={currentValue}
      onValueChange={(value) => {
        const next = choices.find((choice) => choice.value === value);
        if (next === undefined || next.value === currentValue) return;
        const native =
          "nativePriority" in next.patch
            ? (priorities?.find((option) => option.id === next.patch.nativePriority) ?? null)
            : undefined;
        void update(next.patch, {
          priority: next.priority,
          ...(native === undefined
            ? {}
            : { nativePriority: native === null ? null : { id: native.id, name: native.name } }),
        });
      }}
    >
      {choices.map((choice) => (
        <MenuRadioItem key={choice.value} value={choice.value} closeOnClick>
          <span className="flex min-w-0 items-center gap-2">
            <WorkPriorityMark priority={choice.priority} scheme={priorities} />
            <span className="min-w-0 flex-1 truncate">
              {workPriorityLabel(choice.priority, messages)}
            </span>
            <MenuRadioItemIndicator />
          </span>
        </MenuRadioItem>
      ))}
    </MenuRadioGroup>
  );
}

/** The priority menu, opened from `trigger`: the panel's button, or a row's priority text. */
export function WorkPriorityMenu({
  item,
  priorities,
  update,
  trigger,
  children,
}: {
  item: WorkFieldItem;
  priorities: ReadonlyArray<WorkPriorityOption> | null | undefined;
  update: WorkFieldUpdate;
  trigger: ReactElement;
  children: ReactNode;
}) {
  return (
    <Menu>
      <MenuTrigger render={trigger}>{children}</MenuTrigger>
      <MenuPopup align="start">
        <WorkPriorityItems item={item} priorities={priorities} update={update} />
      </MenuPopup>
    </Menu>
  );
}

/** Priority and assignee controls, each shown only where the source can write that field. */
export function WorkItemFieldControls({
  environmentId,
  item,
  can,
  update: write,
  assigneeSuggestions = [],
  priorities,
}: {
  environmentId: EnvironmentId;
  item: WorkItemDetail;
  can: (field: WorkItemField) => boolean;
  update: (patch: FieldPatch) => Promise<WorkWriteOutcome<unknown>>;
  assigneeSuggestions?: ReadonlyArray<WorkPerson> | undefined;
  /** The source's own priorities, highest first; absent where it uses Work's levels. */
  priorities?: ReadonlyArray<WorkPriorityOption> | null | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const current = workItemPriority(item);
  const currentLabel = workPriorityLabel(current, messages);
  // The panel shows a field once its write lands, so it writes the patch alone.
  const update: WorkFieldUpdate = (patch) => write(patch);
  return (
    <>
      {can("priority") ? (
        <WorkPriorityMenu
          item={item}
          priorities={priorities}
          update={update}
          trigger={
            <Button
              size="sm"
              variant="outline"
              aria-label={gt`Priority: ${{ priority: currentLabel }}`}
            />
          }
        >
          <WorkPriorityMark priority={current} scheme={priorities} />
          {currentLabel}
        </WorkPriorityMenu>
      ) : null}
      {can("assignee") ? (
        <WorkAssigneePicker
          environmentId={environmentId}
          item={item}
          searchable={item.capabilities.people}
          assignToMe={item.capabilities.assignToMe === true}
          update={update}
          suggestions={assigneeSuggestions}
        />
      ) : null}
    </>
  );
}

/**
 * The assignee picker: Me where the source can assign its signed-in account, Unassign, and the people
 * it finds or suggests. Opened from the panel's button, or from `trigger`, a row's assignee name.
 */
export function WorkAssigneePicker({
  environmentId,
  item,
  searchable,
  assignToMe,
  update,
  suggestions,
  trigger,
  triggerContent,
  open,
  onOpenChange,
}: {
  environmentId: EnvironmentId;
  item: WorkFieldItem;
  searchable: boolean;
  /** The source can assign its signed-in account, so Me is offered. */
  assignToMe: boolean;
  update: WorkFieldUpdate;
  suggestions: ReadonlyArray<WorkPerson>;
  trigger?: ReactElement | undefined;
  triggerContent?: ReactNode;
  /** Given to open the picker from elsewhere, such as a row's right-click menu. */
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const gt = useGT();
  return (
    <WorkPersonPicker
      environmentId={environmentId}
      sourceId={item.ref.sourceId}
      itemId={item.ref.itemId}
      searchable={searchable}
      suggestions={suggestions}
      label={item.assignee?.label ?? gt`Unassigned`}
      chosen={item.assignee}
      choices={assignToMe ? [workAssignMeChoice(gt`Me`, update)] : []}
      onChoose={(person) => void update({ assignee: person?.id ?? null }, { assignee: person })}
      unassign={item.assignee !== null}
      trigger={trigger}
      triggerContent={triggerContent}
      open={open}
      onOpenChange={onOpenChange}
    />
  );
}

/**
 * Me: the source names its signed-in account, so until the write lands the item shows Me.
 */
export const workAssignMeChoice = (me: string, update: WorkFieldUpdate): WorkPersonChoice => ({
  key: "me",
  label: me,
  onSelect: () => void update({ assignToMe: true }, { assignee: { id: "me", label: me } }),
});

/** A choice listed above the people, such as Me or Unassigned. */
export interface WorkPersonChoice {
  readonly key: string;
  readonly label: string;
  /** The field's value now: listed first, with a check. */
  readonly chosen?: boolean | undefined;
  readonly onSelect: () => void;
}

type PersonRow = WorkPickerRow &
  (
    | { readonly pick: "person"; readonly person: WorkPerson }
    | { readonly pick: "choice"; readonly choice: WorkPersonChoice }
    | { readonly pick: "keep" | "unassign" }
  );

/**
 * The person search of an assignee control: a source's people where it can search them, the
 * suggested names elsewhere, where a typed name is offered as its own row. `chosen` is listed
 * first; `unassign` adds an Unassign row that chooses null.
 */
export function WorkPersonPicker({
  environmentId,
  sourceId,
  itemId,
  searchable,
  suggestions = [],
  label,
  chosen = null,
  choices = [],
  unassign = false,
  onChoose,
  trigger,
  triggerContent,
  open: openAsked,
  onOpenChange,
}: {
  environmentId: EnvironmentId;
  sourceId: WorkSourceId;
  itemId?: WorkItemId | undefined;
  searchable: boolean;
  suggestions?: ReadonlyArray<WorkPerson> | undefined;
  label: string;
  chosen?: WorkPerson | null | undefined;
  choices?: ReadonlyArray<WorkPersonChoice> | undefined;
  unassign?: boolean | undefined;
  onChoose: (person: WorkPerson | null) => void;
  /** The button it opens from; an outline button showing `label` by default. */
  trigger?: ReactElement | undefined;
  triggerContent?: ReactNode;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const [openHere, setOpenHere] = useState(false);
  const open = openAsked ?? openHere;
  const setOpen = (next: boolean) => {
    setOpenHere(next);
    onOpenChange?.(next);
  };
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce timer for the people search
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  // People are only asked for while the picker is open, once per settled search.
  const people = useEnvironmentQuery(
    open && searchable
      ? workEnvironment.people({
          environmentId,
          input: {
            sourceId,
            query: debounced,
            ...(itemId === undefined ? {} : { itemId }),
          },
        })
      : null,
  );
  const close = () => {
    setOpen(false);
    setSearch("");
  };
  const freeText = search.trim();
  const needle = freeText.toLowerCase();
  const found: ReadonlyArray<WorkPerson> = searchable
    ? (people.data?.people ?? []).map((person) => ({ id: person.id, label: person.label }))
    : suggestions.filter((person) => person.label.toLowerCase().includes(needle));
  const offerFreeText =
    !searchable &&
    freeText.length > 0 &&
    chosen?.label !== freeText &&
    !found.some((person) => person.label === freeText);
  const rows: Array<PersonRow> = [
    ...(chosen !== null && chosen.label.toLowerCase().includes(needle)
      ? [{ key: `chosen:${chosen.id}`, label: chosen.label, chosen: true, pick: "keep" as const }]
      : []),
    ...choices
      .filter((choice) => choice.label.toLowerCase().includes(needle))
      .map((choice) => ({
        key: `choice:${choice.key}`,
        label: choice.label,
        chosen: choice.chosen,
        pick: "choice" as const,
        choice,
      })),
    ...found
      .filter((person) => person.id !== chosen?.id)
      .map((person) => ({ key: person.id, label: person.label, pick: "person" as const, person })),
    // Only with no text typed, so Enter on a search that found no one never unassigns.
    ...(unassign && freeText.length === 0
      ? [{ key: "\u0000unassign", label: gt`Unassign`, pick: "unassign" as const }]
      : []),
    ...(offerFreeText
      ? [
          {
            key: "\u0000create",
            label: gt`Assign to ${{ person: freeText }}`,
            create: true,
            pick: "person" as const,
            person: { id: freeText, label: freeText },
          },
        ]
      : []),
  ];
  const pick = (row: PersonRow) => {
    close();
    if (row.pick === "person") onChoose(row.person);
    else if (row.pick === "choice") row.choice.onSelect();
    else if (row.pick === "unassign") onChoose(null);
  };
  return (
    <WorkSearchPicker
      trigger={trigger ?? <Button size="sm" variant="outline" />}
      triggerLabel={gt`Assignee: ${{ person: label }}`}
      triggerContent={triggerContent ?? label}
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      rows={rows}
      query={search}
      onQueryChange={setSearch}
      onPick={pick}
      inputLabel={gt`Find a person`}
      placeholder={searchable ? gt`Find a person` : gt`Assignee`}
      empty={gt`No person matches.`}
      status={
        searchable && people.error ? (
          <p className="text-destructive text-xs">{people.error}</p>
        ) : undefined
      }
    />
  );
}

/**
 * Parent and blocked-by editors. The draft keeps the revision it was opened at, so a save from
 * an older view fails as stale instead of replacing a blocker set someone changed meanwhile.
 * On stale the text is kept; once the newer item shows, the owner reapplies it or discards it.
 */
export function WorkRelationshipEditor({
  item,
  field,
  update,
  display,
}: {
  item: WorkItemDetail;
  field: WorkRelationshipField;
  update: (patch: FieldPatch) => Promise<WorkWriteOutcome<unknown>>;
  /** Shown instead of the bare ids while not editing, such as the parent's key and title. */
  display?: ReactNode;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<WorkRelationshipDraft | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const { attach: attachOpener, returnFocus: returnToOpener } = useEditOpener();
  const label =
    field === "parent"
      ? gt({ context: "parent work item field" })`Parent`
      : gt({ context: "work items blocking this one" })`Blocked by`;
  const current = workRelationshipText(item, field);
  const save = async () => {
    if (draft === null || conflict) return;
    const planned = workRelationshipPatch(draft);
    if ("invalid" in planned) return setInvalid(planned.invalid);
    setInvalid(null);
    const outcome = await update(planned.patch);
    if (outcome._tag === "success") setDraft(null);
    if (outcome._tag === "stale") setConflict(true);
  };
  const close = () => {
    setDraft(null);
    setConflict(false);
    setInvalid(null);
  };
  if (draft === null) {
    return (
      <div className="group/relation flex min-w-0 items-center gap-2">
        <span className="w-20 shrink-0 text-muted-foreground text-xs">{label}</span>
        {display !== undefined ? (
          display
        ) : current.length === 0 ? (
          <span className="text-muted-foreground text-xs">
            <T context="no related work items">None</T>
          </span>
        ) : (
          <span className="min-w-0 break-words font-mono text-xs">{current}</span>
        )}
        {/* A row with a value shows Edit on hover; an empty one, opened by Add, keeps it shown. */}
        <span
          className={
            display !== undefined || current.length > 0
              ? "pointer-fine:opacity-0 pointer-fine:group-focus-within/relation:opacity-100 pointer-fine:group-hover/relation:opacity-100"
              : undefined
          }
        >
          <Button
            ref={attachOpener}
            size="xs"
            variant="ghost-muted"
            onClick={() => setDraft(beginWorkRelationshipDraft(item, field))}
          >
            <T context="verb">Edit</T>
          </Button>
        </span>
      </div>
    );
  }
  const newer = item.revision !== draft.baseRevision;
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <Input
          aria-label={label}
          placeholder={field === "parent" ? gt`Item id` : gt`Item ids, comma-separated`}
          value={draft.value}
          size="sm"
          autoFocus
          onChange={(event) => setDraft({ ...draft, value: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter") void save();
            if (consumeEditEscape(event)) {
              returnToOpener();
              close();
            }
          }}
        />
        <Button size="xs" disabled={conflict} onClick={() => void save()}>
          <T context="verb">Save</T>
        </Button>
        <Button size="xs" variant="outline" onClick={close}>
          <T>Cancel</T>
        </Button>
      </div>
      {invalid ? <p className="text-destructive text-xs">{invalid}</p> : null}
      {conflict ? (
        <div className="space-y-1 text-xs" role="alert">
          <p>
            {newer
              ? gt`${{ key: item.key }} changed while you were editing. Now: ${{
                  current:
                    current.length === 0 ? gt({ context: "no related work items" })`none` : current,
                }}`
              : gt`${{ key: item.key }} changed while you were editing. Loading it…`}
          </p>
          <div className="flex gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={!newer}
              onClick={() => {
                setDraft({ ...draft, baseRevision: item.revision });
                setConflict(false);
              }}
            >
              <T>Reapply my edit</T>
            </Button>
            <Button size="xs" variant="ghost" onClick={close}>
              <T>Discard my edit</T>
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
