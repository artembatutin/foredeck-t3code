import {
  normalizeWorkLabels,
  parseWorkLabelFilter,
  type WorkBoardWorkflowsInput,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { CheckIcon, ListFilterIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { useEnvironmentQuery } from "../../state/query";
import { workEnvironment } from "./state";

/** Whose items a list shows: the signed-in account's, one person's or nobody's. */
export type WorkAssigneeFilter =
  | { readonly kind: "me" }
  | { readonly kind: "unassigned" }
  | { readonly kind: "person"; readonly id: string; readonly label: string };

/** What the Filter menu narrows a list to; each applied value shows as its own chip. */
export interface WorkListFilters {
  readonly assignee: WorkAssigneeFilter | null;
  readonly types: ReadonlyArray<string>;
  readonly statusNames: ReadonlyArray<string>;
  readonly labels: ReadonlyArray<string>;
}

/** What the shown sources can be narrowed by, so the menu offers nothing a source would refuse. */
export interface WorkFilterOffers {
  readonly me: boolean;
  /** Unassigned, and a person where `people` names the one source to find them in. */
  readonly assignee: boolean;
  readonly people: {
    readonly environmentId: EnvironmentId;
    readonly sourceId: WorkSourceId;
  } | null;
  /** The type names to offer; null where no shown source filters by type. */
  readonly types: ReadonlyArray<string> | null;
  /** The sources whose workflows name the statuses to offer; null where none is offered. */
  readonly statuses: WorkBoardWorkflowsInput | null;
}

const toggled = (values: ReadonlyArray<string>, value: string) =>
  values.includes(value) ? values.filter((other) => other !== value) : [...values, value];

/**
 * The one Filter menu of the Work list: assignee, type, status and labels. A choice applies at
 * once and the menu stays open, so several can be made in a row.
 */
export function WorkFilterMenu({
  filters,
  offers,
  onChange,
}: {
  filters: WorkListFilters;
  offers: WorkFilterOffers;
  onChange: (next: WorkListFilters) => void;
}) {
  const gt = useGT();
  const assignee = filters.assignee;
  const setAssignee = (next: WorkAssigneeFilter) =>
    onChange({
      ...filters,
      assignee:
        assignee !== null &&
        assignee.kind === next.kind &&
        (next.kind !== "person" || (assignee.kind === "person" && assignee.id === next.id))
          ? null
          : next,
    });
  return (
    <Popover>
      <PopoverTrigger render={<Button size="sm" variant="outline" />}>
        <ListFilterIcon aria-hidden />
        <T>Filter</T>
      </PopoverTrigger>
      <PopoverPopup width="sm" align="start" padding="compact">
        <div className="max-h-[min(32rem,var(--available-height))] space-y-3 overflow-y-auto">
          {offers.me || offers.assignee ? (
            <FilterSection title={gt`Assignee`}>
              {offers.me ? (
                <FilterOption
                  label={gt`Me`}
                  selected={assignee?.kind === "me"}
                  onSelect={() => setAssignee({ kind: "me" })}
                />
              ) : null}
              {offers.assignee ? (
                <FilterOption
                  label={gt`Unassigned`}
                  selected={assignee?.kind === "unassigned"}
                  onSelect={() => setAssignee({ kind: "unassigned" })}
                />
              ) : null}
              {assignee?.kind === "person" ? (
                <FilterOption
                  label={assignee.label}
                  selected
                  onSelect={() => setAssignee(assignee)}
                />
              ) : null}
              {offers.people === null ? null : (
                <PersonSearch
                  source={offers.people}
                  onSelect={(person) => setAssignee({ kind: "person", ...person })}
                />
              )}
            </FilterSection>
          ) : null}
          {offers.types === null || offers.types.length === 0 ? null : (
            <FilterSection title={gt({ context: "work item type" })`Type`}>
              {offers.types.map((type) => (
                <FilterOption
                  key={type}
                  label={type}
                  selected={filters.types.includes(type)}
                  onSelect={() => onChange({ ...filters, types: toggled(filters.types, type) })}
                />
              ))}
            </FilterSection>
          )}
          {offers.statuses === null ? null : (
            <StatusOptions
              input={offers.statuses}
              selected={filters.statusNames}
              onToggle={(name) =>
                onChange({ ...filters, statusNames: toggled(filters.statusNames, name) })
              }
            />
          )}
          <FilterSection title={gt`Labels`}>
            <LabelInput
              labels={filters.labels}
              onApply={(labels) => onChange({ ...filters, labels })}
            />
          </FilterSection>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function FilterSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1" aria-label={title}>
      <h3 className="px-2 font-medium text-muted-foreground text-xs">{title}</h3>
      {children}
    </section>
  );
}

function FilterOption({
  label,
  selected,
  onSelect,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className="flex min-h-6 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={onSelect}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {selected ? <CheckIcon aria-hidden className="size-4 shrink-0" /> : null}
    </button>
  );
}

/** The statuses of the shown sources' workflows, read only once the menu opens. */
function StatusOptions({
  input,
  selected,
  onToggle,
}: {
  input: WorkBoardWorkflowsInput;
  selected: ReadonlyArray<string>;
  onToggle: (name: string) => void;
}) {
  const gt = useGT();
  const workflows = useAtomValue(workEnvironment.workflows(input));
  const names = [
    ...new Set([
      ...[...workflows.statuses.values()].flatMap((statuses) =>
        (statuses ?? []).map((status) => status.name),
      ),
      ...selected,
    ]),
  ];
  if (names.length === 0) return null;
  return (
    <FilterSection title={gt({ context: "work item status" })`Status`}>
      {names.map((name) => (
        <FilterOption
          key={name}
          label={name}
          selected={selected.includes(name)}
          onSelect={() => onToggle(name)}
        />
      ))}
    </FilterSection>
  );
}

function PersonSearch({
  source,
  onSelect,
}: {
  source: NonNullable<WorkFilterOffers["people"]>;
  onSelect: (person: { readonly id: string; readonly label: string }) => void;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce timer for the people search
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const people = useEnvironmentQuery(
    debounced === ""
      ? null
      : workEnvironment.people({
          environmentId: source.environmentId,
          input: { sourceId: source.sourceId, query: debounced },
        }),
  );
  return (
    <div className="space-y-1 px-1">
      <Input
        aria-label={gt`Find a person`}
        placeholder={gt`Find a person`}
        size="sm"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {(people.data?.people ?? []).map((person) => (
        <FilterOption
          key={person.id}
          label={person.label}
          selected={false}
          onSelect={() => {
            setSearch("");
            onSelect(person);
          }}
        />
      ))}
      {people.error ? <p className="px-2 text-destructive text-xs">{people.error}</p> : null}
    </div>
  );
}

/** Only adds: each applied label is a chip that removes itself, as every other filter is. */
function LabelInput({
  labels,
  onApply,
}: {
  labels: ReadonlyArray<string>;
  onApply: (labels: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const [text, setText] = useState("");
  return (
    <form
      className="flex items-center gap-2 px-1"
      onSubmit={(event) => {
        event.preventDefault();
        const added = parseWorkLabelFilter(text);
        if (added.length === 0) return;
        setText("");
        onApply(normalizeWorkLabels([...labels, ...added]));
      }}
    >
      <Input
        aria-label={gt`Filter by labels`}
        placeholder={labels.length > 0 ? gt`Add another label` : gt`Filter by label`}
        size="sm"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <Button type="submit" size="sm" variant="outline" disabled={text.trim() === ""}>
        <T>Add</T>
      </Button>
    </form>
  );
}

/** The applied filters, each a chip that removes itself alone, kept out of the controls row. */
export function WorkFilterChips({
  filters,
  onChange,
}: {
  filters: WorkListFilters;
  onChange: (next: WorkListFilters) => void;
}) {
  const gt = useGT();
  const assignee = filters.assignee;
  const chips: Array<{ key: string; text: string; remove: () => WorkListFilters }> = [
    ...(assignee === null
      ? []
      : [
          {
            key: "assignee",
            text:
              assignee.kind === "me"
                ? gt`Assignee: Me`
                : assignee.kind === "unassigned"
                  ? gt`Assignee: Unassigned`
                  : gt`Assignee: ${{ person: assignee.label }}`,
            remove: () => ({ ...filters, assignee: null }),
          },
        ]),
    ...filters.types.map((type) => ({
      key: `type:${type}`,
      text: gt`Type: ${{ type }}`,
      remove: () => ({ ...filters, types: filters.types.filter((other) => other !== type) }),
    })),
    ...filters.statusNames.map((status) => ({
      key: `status:${status}`,
      text: gt`Status: ${{ status }}`,
      remove: () => ({
        ...filters,
        statusNames: filters.statusNames.filter((other) => other !== status),
      }),
    })),
    ...filters.labels.map((label) => ({
      key: `label:${label}`,
      text: gt`Label: ${{ label }}`,
      remove: () => ({ ...filters, labels: filters.labels.filter((other) => other !== label) }),
    })),
  ];
  if (chips.length === 0) return null;
  return (
    <ul className="flex flex-wrap items-center gap-1" aria-label={gt`Applied filters`}>
      {chips.map((chip) => (
        <li key={chip.key}>
          <Badge
            variant="secondary"
            size="control"
            render={
              <button
                type="button"
                aria-label={gt`Remove filter ${{ filter: chip.text }}`}
                onClick={() => onChange(chip.remove())}
              />
            }
          >
            {chip.text}
            <XIcon aria-hidden />
          </Badge>
        </li>
      ))}
    </ul>
  );
}
