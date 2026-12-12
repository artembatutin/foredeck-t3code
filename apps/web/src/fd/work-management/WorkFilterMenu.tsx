import {
  normalizeWorkLabels,
  parseWorkLabelFilter,
  type WorkBoardWorkflowsInput,
  workVersionFilterChoices,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkSourceId, WorkVersion } from "@t3tools/contracts/fd/work-management";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, ListFilterIcon, XIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { cn } from "../../lib/utils";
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
  readonly fixVersions: ReadonlyArray<string>;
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
  /** Its items' and the applied type names; null where no shown source filters by type. */
  readonly types: ReadonlyArray<string> | null;
  /** The sources that list their own types, offered whatever the list shows; null where none can. */
  readonly typeSources: {
    readonly environmentId: EnvironmentId;
    readonly sourceIds: ReadonlyArray<WorkSourceId>;
  } | null;
  /** Per type and status, the list's whole result or the board's loaded cards; null until read. */
  readonly counts: WorkFilterCounts | null;
  /** The statuses the listed items carry, offered above the fold; null while the list reads. */
  readonly listedStatuses: ReadonlyArray<string> | null;
  /** The sources whose workflows name the statuses to offer; null where none is offered. */
  readonly statuses: WorkBoardWorkflowsInput | null;
  /** The sources whose versions to offer; null where no shown source has versions. */
  readonly versions: {
    readonly environmentId: EnvironmentId;
    readonly sourceIds: ReadonlyArray<WorkSourceId>;
  } | null;
}

export interface WorkFilterCounts {
  readonly types: ReadonlyMap<string, number>;
  readonly statuses: ReadonlyMap<string, number>;
}

/** Whether an option is offered for the find field's text: every one while it is empty. */
const matches = (query: string, label: string) =>
  label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());

const OPTION_SELECTOR = "[data-filter-option]";

const toggled = (values: ReadonlyArray<string>, value: string) =>
  values.includes(value) ? values.filter((other) => other !== value) : [...values, value];

/**
 * The one Filter menu of the Work list: assignee, type, status, fix version and labels. A choice
 * applies at once and the menu stays open, so several can be made in a row. Its find field narrows
 * every section, and picks with the arrow keys and Enter.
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
  // Types once offered stay offered, so a reload that empties the list moves nothing in the menu.
  const [seenTypes, setSeenTypes] = useState<ReadonlyArray<string>>([]);
  const newTypes = (offers.types ?? []).filter((type) => !seenTypes.includes(type));
  if (newTypes.length > 0) setSeenTypes([...seenTypes, ...newTypes]);
  // The last statuses the list was read with stay above the fold while it reloads.
  const [listedStatuses, setListedStatuses] = useState<ReadonlyArray<string>>([]);
  if (offers.listedStatuses !== null && offers.listedStatuses !== listedStatuses) {
    setListedStatuses(offers.listedStatuses);
  }
  const [query, setQuery] = useState("");
  const finding = query.trim() !== "";
  const scrollerRef = useRef<HTMLDivElement>(null);
  // The active row is marked on its own element, so it follows the row when a pick reorders the
  // list, and is read back on each key press.
  const options = () => [
    ...(scrollerRef.current?.querySelectorAll<HTMLButtonElement>(OPTION_SELECTOR) ?? []),
  ];
  const setActive = (index: number) => {
    options().forEach((option, at) => {
      if (at === index) {
        option.setAttribute("data-active", "");
        option.scrollIntoView({ block: "nearest" });
      } else option.removeAttribute("data-active");
    });
  };
  const changeQuery = (next: string) => {
    setActive(-1);
    setQuery(next);
  };
  const onFindKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      if (query === "") return;
      // Clearing is the whole of this Escape: the menu stays open and the page stays put.
      event.preventDefault();
      event.stopPropagation();
      changeQuery("");
      return;
    }
    const rows = options();
    const count = rows.length;
    if (count === 0) return;
    const current = rows.findIndex((row) => row.hasAttribute("data-active"));
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive(current === -1 ? (step === 1 ? 0 : count - 1) : (current + step + count) % count);
    } else if (event.key === "Enter") {
      event.preventDefault();
      rows[Math.max(0, current)]?.click();
    }
  };
  const shows = (label: string) => matches(query, label);
  // Names only the sections whose rows the find field narrows; labels are typed in, not found.
  const status = offers.statuses !== null;
  const type = offers.types !== null;
  const version = offers.versions !== null;
  const findPlaceholder =
    status && type && version
      ? gt`Find a status, type or version…`
      : status && type
        ? gt`Find a status or type…`
        : status && version
          ? gt`Find a status or version…`
          : type && version
            ? gt`Find a type or version…`
            : status
              ? gt`Find a status…`
              : type
                ? gt`Find a type…`
                : version
                  ? gt`Find a version…`
                  : gt`Find a label…`;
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
      {/* Beside the button, not under it, so the chips and the release line below stay in view. */}
      <PopoverPopup width="sm" side="left" align="start" padding="compact">
        <div className="px-1 pb-2">
          <Input
            aria-label={gt`Find a filter`}
            placeholder={findPlaceholder}
            size="sm"
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            onKeyDown={onFindKeyDown}
          />
        </div>
        {/* 4rem holds the find field and the popup's padding, so the list alone scrolls. */}
        <div
          ref={scrollerRef}
          className="max-h-[calc(var(--available-height)-4rem)] space-y-3 overflow-y-auto [&:has([data-filter-option])>[data-filter-empty]]:hidden"
        >
          {(offers.me || offers.assignee) &&
          (!finding ||
            (offers.me && shows(gt`Me`)) ||
            (offers.assignee && shows(gt`Unassigned`)) ||
            (assignee?.kind === "person" && shows(assignee.label))) ? (
            <FilterSection title={gt`Assignee`}>
              {offers.me && shows(gt`Me`) ? (
                <FilterOption
                  label={gt`Me`}
                  selected={assignee?.kind === "me"}
                  onSelect={() => setAssignee({ kind: "me" })}
                />
              ) : null}
              {offers.assignee && shows(gt`Unassigned`) ? (
                <FilterOption
                  label={gt`Unassigned`}
                  selected={assignee?.kind === "unassigned"}
                  onSelect={() => setAssignee({ kind: "unassigned" })}
                />
              ) : null}
              {assignee?.kind === "person" && shows(assignee.label) ? (
                <FilterOption
                  label={assignee.label}
                  selected
                  onSelect={() => setAssignee(assignee)}
                />
              ) : null}
              {offers.people === null || finding ? null : (
                <PersonSearch
                  source={offers.people}
                  onSelect={(person) => setAssignee({ kind: "person", ...person })}
                />
              )}
            </FilterSection>
          ) : null}
          {offers.types === null ? null : (
            <TypeOptions
              sourceIds={offers.typeSources?.sourceIds ?? []}
              environmentId={offers.typeSources?.environmentId ?? null}
              names={[...seenTypes, ...newTypes, ...filters.types]}
              query={query}
              counts={offers.counts?.types ?? null}
              selected={filters.types}
              onToggle={(type) => onChange({ ...filters, types: toggled(filters.types, type) })}
            />
          )}
          {offers.statuses === null ? null : (
            <StatusOptions
              input={offers.statuses}
              listed={offers.listedStatuses ?? listedStatuses}
              query={query}
              counts={offers.counts?.statuses ?? null}
              selected={filters.statusNames}
              onToggle={(name) =>
                onChange({ ...filters, statusNames: toggled(filters.statusNames, name) })
              }
            />
          )}
          {offers.versions === null ? null : (
            <VersionOptions
              environmentId={offers.versions.environmentId}
              sourceIds={offers.versions.sourceIds}
              versions={[]}
              errors={[]}
              query={query}
              selected={filters.fixVersions}
              onToggle={(name) =>
                onChange({ ...filters, fixVersions: toggled(filters.fixVersions, name) })
              }
            />
          )}
          {finding ? null : (
            <FilterSection title={gt`Labels`}>
              <LabelInput
                labels={filters.labels}
                onApply={(labels) => onChange({ ...filters, labels })}
              />
            </FilterSection>
          )}
          {/* Rows load inside each section, so their absence is read from the rendered rows. */}
          {finding ? (
            <p data-filter-empty className="px-2 py-1.5 text-muted-foreground text-sm">
              {gt`Nothing matches “${{ query: query.trim() }}”`}
            </p>
          ) : null}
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
  count,
  detail,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
  /** Items of the current result with this value; absent where unknown. */
  count?: number | undefined;
  /** A short note beside the label, such as a version's release date. */
  detail?: string | undefined;
}) {
  const muted = count === 0;
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-filter-option
      data-muted={muted ? true : undefined}
      className={cn(
        "flex min-h-6 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent data-active:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
        muted && "text-muted-foreground",
      )}
      onClick={onSelect}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {/* The space keeps the label and the detail apart in the button's accessible name. */}
      {detail === undefined ? null : " "}
      {detail === undefined ? null : (
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{detail}</span>
      )}
      {count === undefined ? null : (
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{count}</span>
      )}
      {selected ? <CheckIcon aria-hidden className="size-4 shrink-0" /> : null}
    </button>
  );
}

/** The order the menu lists types in; other type pickers follow it. */
export const byTypeName = (left: string, right: string) => left.localeCompare(right);

/**
 * Every type of the sources that list theirs, read only once the menu opens, with the names the
 * page knows of. Each level reads one source's types, so the hooks stay in order.
 */
function TypeOptions({
  environmentId,
  sourceIds,
  names,
  query,
  counts,
  selected,
  onToggle,
}: {
  environmentId: EnvironmentId | null;
  sourceIds: ReadonlyArray<WorkSourceId>;
  names: ReadonlyArray<string>;
  query: string;
  counts: ReadonlyMap<string, number> | null;
  selected: ReadonlyArray<string>;
  onToggle: (type: string) => void;
}) {
  const gt = useGT();
  const [sourceId, ...rest] = sourceIds;
  const types = useEnvironmentQuery(
    environmentId === null || sourceId === undefined
      ? null
      : workEnvironment.types({ environmentId, input: { sourceId } }),
  );
  if (sourceId !== undefined) {
    return (
      <TypeOptions
        environmentId={environmentId}
        sourceIds={rest}
        names={[...names, ...(types.data?.types ?? [])]}
        query={query}
        counts={counts}
        selected={selected}
        onToggle={onToggle}
      />
    );
  }
  const offered = [...new Set(names)].filter((type) => matches(query, type)).toSorted(byTypeName);
  if (offered.length === 0) return null;
  return (
    <FilterSection title={gt({ context: "work item type" })`Type`}>
      {offered.map((type) => (
        <FilterOption
          key={type}
          label={type}
          count={counts === null ? undefined : (counts.get(type) ?? 0)}
          selected={selected.includes(type)}
          onSelect={() => onToggle(type)}
        />
      ))}
    </FilterSection>
  );
}

/**
 * The statuses of the shown sources' workflows, read only once the menu opens: those the listed
 * items carry or that are applied first, every other one folded. Finding, every match is listed.
 */
function StatusOptions({
  input,
  listed,
  query,
  counts,
  selected,
  onToggle,
}: {
  input: WorkBoardWorkflowsInput;
  listed: ReadonlyArray<string>;
  query: string;
  counts: ReadonlyMap<string, number> | null;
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
  const isTop = (name: string) => listed.includes(name) || selected.includes(name);
  const top = names.filter(isTop);
  const rest = names.filter((name) => !isTop(name));
  const [foldOpen, setFoldOpen] = useState(false);
  const finding = query.trim() !== "";
  const found = [...top, ...rest].filter((name) => matches(query, name));
  if (found.length === 0) return null;
  const option = (name: string) => (
    <FilterOption
      key={name}
      label={name}
      count={counts === null ? undefined : (counts.get(name) ?? 0)}
      selected={selected.includes(name)}
      onSelect={() => onToggle(name)}
    />
  );
  return (
    <FilterSection title={gt({ context: "work item status" })`Status`}>
      {finding ? (
        found.map(option)
      ) : (
        <>
          {top.map(option)}
          {rest.length === 0 ? null : (
            <FoldToggle open={foldOpen} onToggle={() => setFoldOpen(!foldOpen)}>
              {gt`All statuses (${{ count: rest.length }})`}
            </FoldToggle>
          )}
          {foldOpen ? rest.map(option) : null}
        </>
      )}
    </FilterSection>
  );
}

function FoldToggle({
  open,
  onToggle,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      className="flex min-h-6 w-full items-center gap-1 rounded-md px-2 py-1.5 text-left text-muted-foreground text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={onToggle}
    >
      <ChevronRightIcon aria-hidden className={open ? "size-3.5 rotate-90" : "size-3.5"} />
      {children}
    </button>
  );
}

/**
 * The shown sources' versions, read only once the menu opens: selected first, then unreleased by
 * date, released folded. Each level reads one source's versions, so the hooks stay in order.
 * Finding, every match is listed, released ones included.
 */
function VersionOptions({
  environmentId,
  sourceIds,
  versions,
  errors,
  query,
  selected,
  onToggle,
}: {
  environmentId: EnvironmentId;
  sourceIds: ReadonlyArray<WorkSourceId>;
  versions: ReadonlyArray<WorkVersion>;
  errors: ReadonlyArray<string>;
  query: string;
  selected: ReadonlyArray<string>;
  onToggle: (name: string) => void;
}) {
  const gt = useGT();
  const [sourceId, ...rest] = sourceIds;
  const read = useEnvironmentQuery(
    sourceId === undefined
      ? null
      : workEnvironment.versions({ environmentId, input: { sourceId } }),
  );
  const [foldOpen, setFoldOpen] = useState(false);
  if (sourceId !== undefined) {
    return (
      <VersionOptions
        environmentId={environmentId}
        sourceIds={rest}
        versions={[...versions, ...(read.data?.versions ?? [])]}
        errors={read.error ? [...errors, read.error] : errors}
        query={query}
        selected={selected}
        onToggle={onToggle}
      />
    );
  }
  const names = new Set<string>();
  const choices = workVersionFilterChoices(
    versions.filter((version) => !names.has(version.name) && names.add(version.name)),
    selected,
  );
  const { released } = choices;
  const top = [...choices.selected, ...choices.unreleased];
  const finding = query.trim() !== "";
  const found = [...top, ...released].filter((version) => matches(query, version.name));
  if (finding && found.length === 0) return null;
  const option = (version: WorkVersion) => (
    <FilterOption
      key={version.name}
      label={version.name}
      detail={version.releaseDate ?? undefined}
      selected={selected.includes(version.name)}
      onSelect={() => onToggle(version.name)}
    />
  );
  return (
    <FilterSection title={gt`Fix version`}>
      {finding ? (
        found.map(option)
      ) : (
        <>
          {top.map(option)}
          {released.length === 0 ? null : (
            <FoldToggle open={foldOpen} onToggle={() => setFoldOpen(!foldOpen)}>
              {gt`Released (${{ count: released.length }})`}
            </FoldToggle>
          )}
          {foldOpen ? released.map(option) : null}
        </>
      )}
      {errors.map((error) => (
        <p key={error} className="px-2 text-destructive text-xs">
          {error}
        </p>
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
    ...filters.fixVersions.map((version) => ({
      key: `version:${version}`,
      text: gt`Fix version: ${{ version }}`,
      remove: () => ({
        ...filters,
        fixVersions: filters.fixVersions.filter((other) => other !== version),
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
