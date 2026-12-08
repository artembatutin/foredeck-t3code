import {
  beginWorkRelationshipDraft,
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
  WorkItemPatch,
  WorkPerson,
  WorkPriority,
} from "@t3tools/contracts/fd/work-management";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { type ReactNode, useEffect, useState } from "react";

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
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { useEnvironmentQuery } from "../../state/query";
import { workEnvironment } from "./state";

/** The one wording of each priority, shared by the menu, its button, the read-only badge and rows. */
export const PRIORITY_LABELS: Record<WorkPriority | "none", string | Msg> = {
  high: msg({ context: "work item priority" })`High`,
  medium: msg({ context: "work item priority" })`Medium`,
  low: msg({ context: "work item priority" })`Low`,
  none: msg("No priority"),
};

const PRIORITIES = (["high", "medium", "low", "none"] as const).map((value) => ({
  value,
  label: PRIORITY_LABELS[value],
}));

type FieldPatch = Omit<WorkItemPatch, "ref">;

/** Priority and assignee controls, each shown only where the source can write that field. */
export function WorkItemFieldControls({
  environmentId,
  item,
  can,
  update,
  assigneeSuggestions = [],
}: {
  environmentId: EnvironmentId;
  item: WorkItemDetail;
  can: (field: WorkItemField) => boolean;
  update: (patch: FieldPatch) => Promise<WorkWriteOutcome<unknown>>;
  assigneeSuggestions?: ReadonlyArray<WorkPerson> | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <>
      {can("priority") ? (
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="sm"
                variant="outline"
                aria-label={gt`Priority: ${{ priority: messages(PRIORITY_LABELS[item.priority ?? "none"]) }}`}
              />
            }
          >
            {messages(PRIORITY_LABELS[item.priority ?? "none"])}
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuRadioGroup
              value={item.priority ?? "none"}
              onValueChange={(value) => {
                const next = PRIORITIES.find((entry) => entry.value === value)?.value;
                if (next === undefined || next === (item.priority ?? "none")) return;
                void update({ priority: next === "none" ? null : next });
              }}
            >
              {PRIORITIES.map((entry) => (
                <MenuRadioItem key={entry.value} value={entry.value}>
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{messages(entry.label)}</span>
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuPopup>
        </Menu>
      ) : null}
      {can("assignee") ? (
        <AssigneePicker
          environmentId={environmentId}
          item={item}
          update={update}
          suggestions={assigneeSuggestions}
        />
      ) : null}
    </>
  );
}

function AssigneePicker({
  environmentId,
  item,
  update,
  suggestions,
}: {
  environmentId: EnvironmentId;
  item: WorkItemDetail;
  update: (patch: FieldPatch) => Promise<WorkWriteOutcome<unknown>>;
  suggestions: ReadonlyArray<WorkPerson>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce timer for the people search
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  // People are only asked for while the picker is open, once per settled search.
  const people = useEnvironmentQuery(
    open && item.capabilities.people
      ? workEnvironment.people({
          environmentId,
          input: { sourceId: item.ref.sourceId, query: debounced, itemId: item.ref.itemId },
        })
      : null,
  );
  const choose = (assignee: string | null) => {
    setOpen(false);
    setSearch("");
    void update({ assignee });
  };
  const freeText = search.trim();
  const needle = freeText.toLowerCase();
  const matches = suggestions.filter((person) => person.label.toLowerCase().includes(needle));
  const offerFreeText = freeText.length > 0 && !matches.some((person) => person.label === freeText);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button size="sm" variant="outline" />}>
        {item.assignee?.label ?? gt`Unassigned`}
      </PopoverTrigger>
      <PopoverPopup width="sm" align="start" padding="compact">
        <div className="space-y-2">
          <Input
            aria-label={gt`Find a person`}
            placeholder={item.capabilities.people ? gt`Find a person` : gt`Assignee`}
            value={search}
            size="sm"
            autoFocus
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !item.capabilities.people && freeText.length > 0) {
                choose(freeText);
              }
            }}
          />
          <div className="max-h-56 overflow-y-auto">
            {item.capabilities.people ? (
              (people.data?.people ?? []).map((person) => (
                <PersonRow
                  key={person.id}
                  label={person.label}
                  onSelect={() => choose(person.id)}
                />
              ))
            ) : (
              <>
                {matches.map((person) => (
                  <PersonRow
                    key={person.id}
                    label={person.label}
                    onSelect={() => choose(person.id)}
                  />
                ))}
                {offerFreeText ? (
                  <PersonRow
                    label={gt`Assign to ${{ person: freeText }}`}
                    onSelect={() => choose(freeText)}
                  />
                ) : null}
              </>
            )}
            {item.capabilities.people && people.error ? (
              <p className="px-2 text-destructive text-xs">{people.error}</p>
            ) : null}
          </div>
          {item.assignee !== null ? (
            <Button size="sm" variant="outline" onClick={() => choose(null)}>
              <T>Unassign</T>
            </Button>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function PersonRow({ label, onSelect }: { label: string; onSelect: () => void }) {
  return (
    <button
      type="button"
      className="min-h-6 w-full truncate rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={onSelect}
    >
      {label}
    </button>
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
      <div className="flex min-w-0 items-center gap-2">
        <span className="w-20 shrink-0 text-muted-foreground text-xs">{label}</span>
        {display !== undefined && display !== null ? (
          display
        ) : current.length === 0 ? (
          <span className="text-muted-foreground text-xs">
            <T context="no related work items">None</T>
          </span>
        ) : (
          <span className="min-w-0 break-words font-mono text-xs">{current}</span>
        )}
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => setDraft(beginWorkRelationshipDraft(item, field))}
        >
          <T context="verb">Edit</T>
        </Button>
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
            if (event.key === "Escape") close();
          }}
        />
        <Button size="xs" disabled={conflict} onClick={() => void save()}>
          <T context="verb">Save</T>
        </Button>
        <Button size="xs" variant="ghost" onClick={close}>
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
