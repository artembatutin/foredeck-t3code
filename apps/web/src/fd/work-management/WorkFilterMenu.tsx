import {
  normalizeWorkLabels,
  type WorkStatusMark as WorkStatusMarkKind,
  workVersionFilterChoices,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkSourceId, WorkVersion } from "@t3tools/contracts/fd/work-management";
import { part, plural, T, useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ListFilterIcon,
  XIcon,
} from "lucide-react";
import { FdDisclosureChevron } from "../list-rows";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { workLabelChoices } from "./labelChoices";
import { WorkStatusMark } from "./shared";
import { workEnvironment } from "./state";

/** Whose items a list shows: the signed-in account's, one person's or nobody's. */
export type WorkAssigneeFilter =
  | { readonly kind: "me" }
  | { readonly kind: "unassigned" }
  | { readonly kind: "person"; readonly id: string; readonly label: string };

/** What the Filter menu narrows a list to; each filtered field shows as its own chip. */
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
  /** The statuses the listed items carry; null while the list reads. */
  readonly listedStatuses: ReadonlyArray<string> | null;
  /** The labels the listed items carry; null while the list reads. */
  readonly listedLabels: ReadonlyArray<string> | null;
  /** The mark of each listed status, by name. */
  readonly statusMarks?: ReadonlyMap<string, WorkStatusMarkKind> | undefined;
  /** Status names in board column order; the menu lists them so, any others after by name. */
  readonly statusOrder?: ReadonlyArray<string> | undefined;
  /** Whether a shown source filters by status. */
  readonly statuses: boolean;
  /** The sources whose versions to offer; null where no shown source has versions. */
  readonly versions: {
    readonly environmentId: EnvironmentId;
    readonly sourceIds: ReadonlyArray<WorkSourceId>;
  } | null;
}

export interface WorkFilterCounts {
  readonly types: ReadonlyMap<string, number>;
  readonly statuses: ReadonlyMap<string, number>;
  readonly labels: ReadonlyMap<string, number>;
}

type WorkFilterField = "assignee" | "type" | "status" | "version" | "labels";

/** What the Filter menu shows: closed (null), every field's top values (`field: null`) or one field's. */
export type WorkFilterMenuView = { readonly field: WorkFilterField | null } | null;

/** Whether an option is offered for the find field's text: every one while it is empty. */
const matches = (query: string, label: string) =>
  label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());

const OPTION_SELECTOR = "[data-filter-option]";

const toggled = (values: ReadonlyArray<string>, value: string) =>
  values.includes(value) ? values.filter((other) => other !== value) : [...values, value];

/** Applied values first, in the order they were applied, then the rest as given. */
const appliedFirst = (names: ReadonlyArray<string>, applied: ReadonlyArray<string>) => [
  ...new Set([...applied, ...names.filter((name) => !applied.includes(name))]),
];

/** How many values a field shows at the first level before its "More…". */
const PREVIEW_SIZE = 6;

/** A field at the first level: its applied values as the menu opened, and its full list. */
interface Preview {
  readonly applied: ReadonlyArray<string>;
  readonly counts: ReadonlyMap<string, number> | null;
  /** Whether a pick was made since the menu opened, which fixes the order until it closes. */
  readonly steady: boolean;
  readonly onMore: () => void;
}

/**
 * A field's first-level values: those applied as the menu opened, then the most held, then by
 * name. From the first pick the order holds, so the reload a pick causes never moves a row under
 * the pointer; values it brings go under "More…", and one applied from the full list stays shown.
 */
function usePreviewed(
  names: ReadonlyArray<string>,
  preview: Preview | null,
  applied: ReadonlyArray<string>,
  /** Ranks the values in place of most held first. */
  rank?: (left: string, right: string) => number,
) {
  const counts = preview?.counts ?? null;
  const ranked =
    preview === null
      ? []
      : appliedFirst(
          [...new Set(names)].toSorted(
            rank ??
              ((left, right) =>
                (counts?.get(right) ?? 0) - (counts?.get(left) ?? 0) || byTypeName(left, right)),
          ),
          preview.applied,
        );
  const steady = preview?.steady === true;
  const [kept, setKept] = useState<ReadonlyArray<string> | null>(null);
  if (steady && kept === null) setKept(ranked);
  else if (!steady && kept !== null) setKept(null);
  if (preview === null) return null;
  const order = (steady ? kept : null) ?? ranked;
  const top = order.slice(0, PREVIEW_SIZE);
  const shown = [...top, ...applied.filter((name) => !top.includes(name))];
  return { shown, more: [...order, ...names].some((name) => !shown.includes(name)) };
}

const appliedValues = (filters: WorkListFilters, field: Exclude<WorkFilterField, "assignee">) =>
  field === "type"
    ? filters.types
    : field === "status"
      ? filters.statusNames
      : field === "version"
        ? filters.fixVersions
        : filters.labels;

type Gt = ReturnType<typeof useGT>;

const fieldTitle = (gt: Gt, field: WorkFilterField) =>
  field === "assignee"
    ? gt`Assignee`
    : field === "type"
      ? gt({ context: "work item type" })`Type`
      : field === "status"
        ? gt({ context: "work item status" })`Status`
        : field === "version"
          ? gt`Fix version`
          : gt`Labels`;

/** A field's applied values in a few words, as its menu row and its chip show them; null if none. */
const appliedSummary = (
  gt: Gt,
  filters: WorkListFilters,
  field: WorkFilterField,
): string | null => {
  if (field === "assignee") {
    const assignee = filters.assignee;
    return assignee === null
      ? null
      : assignee.kind === "me"
        ? gt`Me`
        : assignee.kind === "unassigned"
          ? gt`Unassigned`
          : assignee.label;
  }
  const values = appliedValues(filters, field);
  if (values.length === 0) return null;
  if (values.length === 1) return values[0]!;
  const count = values.length;
  return field === "type"
    ? gt`${plural({ count }, { one: part`${{ count }} type`, other: part`${{ count }} types` })}`
    : field === "status"
      ? gt`${plural({ count }, { one: part`${{ count }} status`, other: part`${{ count }} statuses` })}`
      : field === "version"
        ? gt`${plural({ count }, { one: part`${{ count }} version`, other: part`${{ count }} versions` })}`
        : gt`${plural({ count }, { one: part`${{ count }} label`, other: part`${{ count }} labels` })}`;
};

const withoutField = (filters: WorkListFilters, field: WorkFilterField): WorkListFilters =>
  field === "assignee"
    ? { ...filters, assignee: null }
    : field === "type"
      ? { ...filters, types: [] }
      : field === "status"
        ? { ...filters, statusNames: [] }
        : field === "version"
          ? { ...filters, fixVersions: [] }
          : { ...filters, labels: [] };

/** The fields the shown sources offer, in the menu's order; labels are always offered. */
const offeredFields = (offers: WorkFilterOffers): ReadonlyArray<WorkFilterField> => [
  ...(offers.me || offers.assignee ? (["assignee"] as const) : []),
  ...(offers.types === null ? [] : (["type"] as const)),
  ...(offers.statuses ? (["status"] as const) : []),
  ...(offers.versions === null ? [] : (["version"] as const)),
  "labels",
];

/**
 * The Work list and board's Filter menu. Its first level shows each field's most held values, one
 * click each; "More…" or a field's title opens all its values. A pick applies at once and the menu
 * stays open. One find field searches every field, or the open one; Escape goes back a level.
 */
export function WorkFilterMenu({
  filters,
  offers,
  onChange,
  view,
  onViewChange,
}: {
  filters: WorkListFilters;
  offers: WorkFilterOffers;
  onChange: (next: WorkListFilters) => void;
  view: WorkFilterMenuView;
  onViewChange: (next: WorkFilterMenuView) => void;
}) {
  const gt = useGT();
  // Types, statuses and labels once offered stay offered, so a reload or a narrower result that
  // drops them moves nothing in the menu.
  const [seenTypes, setSeenTypes] = useState<ReadonlyArray<string>>([]);
  const newTypes = (offers.types ?? []).filter((type) => !seenTypes.includes(type));
  if (newTypes.length > 0) setSeenTypes([...seenTypes, ...newTypes]);
  const [seenStatuses, setSeenStatuses] = useState<ReadonlyArray<string>>([]);
  const newStatuses = (offers.listedStatuses ?? []).filter(
    (status) => !seenStatuses.includes(status),
  );
  if (newStatuses.length > 0) setSeenStatuses([...seenStatuses, ...newStatuses]);
  const [seenLabels, setSeenLabels] = useState<ReadonlyArray<string>>([]);
  const newLabels = (offers.listedLabels ?? []).filter((label) => !seenLabels.includes(label));
  if (newLabels.length > 0) setSeenLabels([...seenLabels, ...newLabels]);
  const applied =
    (filters.assignee === null ? 0 : 1) +
    [filters.types, filters.statusNames, filters.fixVersions, filters.labels].filter(
      (values) => values.length > 0,
    ).length;
  const field = view?.field ?? null;
  // What was applied as the menu opened, and whether a pick was made since, order the first level.
  const [opened, setOpened] = useState<{ filters: WorkListFilters; picked: boolean } | null>(null);
  if (view !== null && opened === null) setOpened({ filters, picked: false });
  else if (view === null && opened !== null) setOpened(null);
  const openedFilters = opened?.filters ?? filters;
  const change = (next: WorkListFilters) => {
    if (opened !== null && !opened.picked) setOpened({ ...opened, picked: true });
    onChange(next);
  };
  // The text belongs to the level it was typed at, so moving between levels starts empty.
  const [typed, setTyped] = useState<{ field: WorkFilterField | null; text: string }>({
    field: null,
    text: "",
  });
  const query = typed.field === field ? typed.text : "";
  const finding = query.trim() !== "";
  const inputRef = useRef<HTMLInputElement>(null);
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
    setTyped({ field, text: next });
  };
  const openField = (next: WorkFilterField | null) => {
    setActive(-1);
    setTyped({ field: next, text: "" });
    onViewChange({ field: next });
    inputRef.current?.focus();
  };
  const onFindKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      if (query === "" && field === null) return;
      // Clearing the text, or going back a level, is the whole of this Escape: the menu stays open.
      event.preventDefault();
      event.stopPropagation();
      if (query === "") openField(null);
      else changeQuery("");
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
  const findPlaceholder =
    field === "assignee"
      ? offers.people === null
        ? gt`Find an assignee…`
        : gt`Find a person…`
      : field === "type"
        ? gt`Find a type…`
        : field === "status"
          ? gt`Find a status…`
          : field === "version"
            ? gt`Find a version…`
            : field === "labels"
              ? gt`Find a label…`
              : gt`Find a filter…`;
  const assignee = filters.assignee;
  const setAssignee = (next: WorkAssigneeFilter) =>
    change({
      ...filters,
      assignee:
        assignee !== null &&
        assignee.kind === next.kind &&
        (next.kind !== "person" || (assignee.kind === "person" && assignee.id === next.id))
          ? null
          : next,
    });
  // At the first level every field is listed under its title; inside one, only its own.
  const grouped = field === null;
  const shows = (shown: WorkFilterField) => grouped || field === shown;
  const fields = offeredFields(offers);
  const preview = (
    shown: Exclude<WorkFilterField, "assignee">,
    counts: ReadonlyMap<string, number> | null,
  ): Preview | null =>
    grouped && !finding
      ? {
          applied: appliedValues(openedFilters, shown),
          counts,
          steady: opened?.picked === true,
          onMore: () => openField(shown),
        }
      : null;
  return (
    <Popover
      open={view !== null}
      onOpenChange={(open) => {
        setTyped({ field: null, text: "" });
        onViewChange(open ? { field: null } : null);
      }}
    >
      <PopoverTrigger render={<Button size="sm" variant="outline" />}>
        <ListFilterIcon aria-hidden />
        <T>Filter</T>
        {applied === 0 ? null : (
          <span data-filter-count="" className="font-medium tabular-nums text-foreground">
            {applied}
          </span>
        )}
      </PopoverTrigger>
      {/* Under the button at the toolbar's right, clear of the chips, which start at its left. */}
      <PopoverPopup width="sm" side="bottom" align="end" padding="compact" initialFocus={inputRef}>
        {field === null ? null : (
          <div className="flex items-center gap-1 pb-1">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Back to filters`}
              onClick={() => openField(null)}
            >
              <ChevronLeftIcon aria-hidden />
            </Button>
            <h3 className="font-medium text-sm">{fieldTitle(gt, field)}</h3>
          </div>
        )}
        <div className="px-1 pb-2">
          <Input
            ref={inputRef}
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
          {fields.includes("assignee") && shows("assignee") ? (
            <AssigneeOptions
              offers={offers}
              assignee={assignee}
              query={query}
              heading={grouped}
              preview={
                grouped && !finding
                  ? { opened: openedFilters.assignee, onMore: () => openField("assignee") }
                  : null
              }
              onSelect={setAssignee}
            />
          ) : null}
          {offers.types !== null && shows("type") ? (
            <TypeOptions
              sourceIds={offers.typeSources?.sourceIds ?? []}
              environmentId={offers.typeSources?.environmentId ?? null}
              names={[...seenTypes, ...newTypes]}
              query={query}
              heading={grouped}
              preview={preview("type", offers.counts?.types ?? null)}
              counts={offers.counts?.types ?? null}
              selected={filters.types}
              onToggle={(type) => change({ ...filters, types: toggled(filters.types, type) })}
            />
          ) : null}
          {offers.statuses && shows("status") ? (
            <StatusOptions
              names={[...seenStatuses, ...newStatuses]}
              query={query}
              heading={grouped}
              preview={preview("status", offers.counts?.statuses ?? null)}
              counts={offers.counts?.statuses ?? null}
              marks={offers.statusMarks ?? NO_MARKS}
              order={offers.statusOrder ?? NO_ORDER}
              selected={filters.statusNames}
              onToggle={(name) =>
                change({ ...filters, statusNames: toggled(filters.statusNames, name) })
              }
            />
          ) : null}
          {offers.versions !== null && shows("version") ? (
            <VersionOptions
              environmentId={offers.versions.environmentId}
              sourceIds={offers.versions.sourceIds}
              versions={[]}
              errors={[]}
              query={query}
              heading={grouped}
              preview={preview("version", null)}
              selected={filters.fixVersions}
              onToggle={(name) =>
                change({ ...filters, fixVersions: toggled(filters.fixVersions, name) })
              }
            />
          ) : null}
          {shows("labels") ? (
            <LabelOptions
              names={[...seenLabels, ...newLabels]}
              query={query}
              heading={grouped}
              preview={preview("labels", offers.counts?.labels ?? null)}
              counts={offers.counts?.labels ?? null}
              selected={filters.labels}
              onToggle={(label) =>
                change({
                  ...filters,
                  labels: normalizeWorkLabels(toggled(filters.labels, label)),
                })
              }
            />
          ) : null}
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

function FilterSection({
  field,
  title,
  heading,
  onOpen,
  children,
}: {
  field: WorkFilterField;
  title: string;
  /** Shown where several fields are listed together; a field opened alone has its title above. */
  heading: boolean;
  /** At the first level, opens the field's full list from its title. */
  onOpen?: (() => void) | undefined;
  children: ReactNode;
}) {
  return (
    <section className="space-y-0.5" aria-label={title}>
      {!heading ? null : onOpen === undefined ? (
        <h3 className="px-2 pt-1 font-medium text-muted-foreground text-xs">{title}</h3>
      ) : (
        <h3>
          <button
            type="button"
            data-filter-field={field}
            className="group flex w-full items-center gap-1 rounded-md px-2 pt-1 text-left font-medium text-muted-foreground text-xs hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={onOpen}
          >
            {title}
            <ChevronRightIcon
              aria-hidden
              className="size-3 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
            />
          </button>
        </h3>
      )}
      {children}
    </section>
  );
}

/** The last row of a field at the first level: opens all of its values, with their find field. */
function MoreOption({ onSelect }: { onSelect: () => void }) {
  return (
    <button
      type="button"
      data-filter-option
      data-filter-more
      className="flex min-h-6 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-muted-foreground text-sm hover:bg-accent data-active:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={onSelect}
    >
      <span className="min-w-0 flex-1 truncate">
        <T>More…</T>
      </span>
      <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
    </button>
  );
}

function FilterOption({
  label,
  mark,
  selected,
  onSelect,
  count,
  detail,
}: {
  label: string;
  /** A status's mark, drawn before its name. */
  mark?: WorkStatusMarkKind | undefined;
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
        "flex min-h-6 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent data-active:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        muted && "text-muted-foreground",
      )}
      onClick={onSelect}
    >
      <span className="min-w-0 flex-1 truncate">
        {mark === undefined ? null : (
          <WorkStatusMark mark={mark} className="me-2 inline-block align-[-0.125em]" />
        )}
        {label}
      </span>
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

/** The people a source finds for the typed text, read a moment after typing stops. */
function usePeopleSearch(source: WorkFilterOffers["people"], query: string) {
  const [debounced, setDebounced] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce timer for the people search
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);
  return useEnvironmentQuery(
    source === null || debounced === "" || query.trim() === ""
      ? null
      : workEnvironment.people({
          environmentId: source.environmentId,
          input: { sourceId: source.sourceId, query: debounced },
        }),
  );
}

/**
 * The applied assignee first, then Me and Unassigned, then the people found for the text. At the
 * first level the rows keep the order they opened in, and "More…" finds a person.
 */
function AssigneeOptions({
  offers,
  assignee,
  query,
  heading,
  preview,
  onSelect,
}: {
  offers: WorkFilterOffers;
  assignee: WorkAssigneeFilter | null;
  query: string;
  heading: boolean;
  preview: { readonly opened: WorkAssigneeFilter | null; readonly onMore: () => void } | null;
  onSelect: (next: WorkAssigneeFilter) => void;
}) {
  const gt = useGT();
  const people = usePeopleSearch(offers.people, query);
  const labelOf = (choice: WorkAssigneeFilter) =>
    choice.kind === "me" ? gt`Me` : choice.kind === "unassigned" ? gt`Unassigned` : choice.label;
  const keyOf = (choice: WorkAssigneeFilter) =>
    choice.kind === "person" ? `person:${choice.id}` : choice.kind;
  if (preview !== null) {
    const shown: Array<WorkAssigneeFilter> = [
      ...(preview.opened?.kind === "person" ? [preview.opened] : []),
      ...(offers.me ? [{ kind: "me" } as const] : []),
      ...(offers.assignee ? [{ kind: "unassigned" } as const] : []),
    ];
    if (assignee !== null && !shown.some((choice) => keyOf(choice) === keyOf(assignee))) {
      shown.push(assignee);
    }
    return (
      <FilterSection field="assignee" title={gt`Assignee`} heading onOpen={preview.onMore}>
        {shown.map((choice) => (
          <FilterOption
            key={keyOf(choice)}
            label={labelOf(choice)}
            selected={assignee !== null && keyOf(choice) === keyOf(assignee)}
            onSelect={() => onSelect(choice)}
          />
        ))}
        {offers.people === null ? null : <MoreOption onSelect={preview.onMore} />}
      </FilterSection>
    );
  }
  const choices: Array<WorkAssigneeFilter> = [
    ...(assignee === null ? [] : [assignee]),
    ...(offers.me && assignee?.kind !== "me" ? [{ kind: "me" } as const] : []),
    ...(offers.assignee && assignee?.kind !== "unassigned"
      ? [{ kind: "unassigned" } as const]
      : []),
  ].filter((choice) => matches(query, labelOf(choice)));
  const found = (people.data?.people ?? []).filter(
    (person) => !(assignee?.kind === "person" && assignee.id === person.id),
  );
  if (heading && choices.length === 0 && found.length === 0 && !people.error) return null;
  return (
    <FilterSection field="assignee" title={gt`Assignee`} heading={heading}>
      {choices.map((choice) => (
        <FilterOption
          key={keyOf(choice)}
          label={labelOf(choice)}
          selected={choice === assignee}
          onSelect={() => onSelect(choice)}
        />
      ))}
      {found.map((person) => (
        <FilterOption
          key={person.id}
          label={person.label}
          selected={false}
          onSelect={() => onSelect({ kind: "person", id: person.id, label: person.label })}
        />
      ))}
      {people.error ? <p className="px-2 text-destructive text-xs">{people.error}</p> : null}
    </FilterSection>
  );
}

/** The order the menu lists types in; other type pickers follow it. */
export const byTypeName = (left: string, right: string) => left.localeCompare(right);

const NO_ORDER: ReadonlyArray<string> = [];

/** Names in `order` first, as it lists them, then the rest by name. */
const byBoardOrder = (order: ReadonlyArray<string>) => {
  const rank = (name: string) => {
    const at = order.findIndex((other) => other.toLowerCase() === name.toLowerCase());
    return at === -1 ? order.length : at;
  };
  return (left: string, right: string) => rank(left) - rank(right) || byTypeName(left, right);
};

/**
 * Every type of the sources that list theirs, read only once the field is shown, with the names
 * the page knows of; applied ones first. Each level reads one source's types, so the hooks stay
 * in order.
 */
function TypeOptions({
  environmentId,
  sourceIds,
  names,
  query,
  heading,
  preview,
  counts,
  selected,
  onToggle,
}: {
  environmentId: EnvironmentId | null;
  sourceIds: ReadonlyArray<WorkSourceId>;
  names: ReadonlyArray<string>;
  query: string;
  heading: boolean;
  preview: Preview | null;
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
  const shown = usePreviewed(names, preview, selected);
  if (sourceId !== undefined) {
    return (
      <TypeOptions
        environmentId={environmentId}
        sourceIds={rest}
        names={[...names, ...(types.data?.types ?? [])]}
        query={query}
        heading={heading}
        preview={preview}
        counts={counts}
        selected={selected}
        onToggle={onToggle}
      />
    );
  }
  const offered =
    shown?.shown ??
    appliedFirst([...new Set(names)].toSorted(byTypeName), selected).filter((type) =>
      matches(query, type),
    );
  if (heading && offered.length === 0) return null;
  return (
    <FilterSection
      field="type"
      title={gt({ context: "work item type" })`Type`}
      heading={heading}
      onOpen={preview?.onMore}
    >
      {offered.map((type) => (
        <FilterOption
          key={type}
          label={type}
          count={counts === null ? undefined : (counts.get(type) ?? 0)}
          selected={selected.includes(type)}
          onSelect={() => onToggle(type)}
        />
      ))}
      {shown?.more && preview !== null ? <MoreOption onSelect={preview.onMore} /> : null}
    </FilterSection>
  );
}

const NO_MARKS: ReadonlyMap<string, WorkStatusMarkKind> = new Map();

/**
 * The statuses the listed items carry, applied ones first. A status no item has is not offered,
 * however long the source's workflow, unless it is applied.
 */
function StatusOptions({
  names,
  query,
  heading,
  preview,
  counts,
  marks,
  order,
  selected,
  onToggle,
}: {
  names: ReadonlyArray<string>;
  query: string;
  heading: boolean;
  preview: Preview | null;
  counts: ReadonlyMap<string, number> | null;
  marks: ReadonlyMap<string, WorkStatusMarkKind>;
  order: ReadonlyArray<string>;
  selected: ReadonlyArray<string>;
  onToggle: (name: string) => void;
}) {
  const gt = useGT();
  const shown = usePreviewed(
    names,
    preview,
    selected,
    order.length > 0 ? byBoardOrder(order) : undefined,
  );
  const offered =
    shown?.shown ??
    appliedFirst(names.toSorted(byBoardOrder(order)), selected).filter((name) =>
      matches(query, name),
    );
  if (heading && offered.length === 0) return null;
  return (
    <FilterSection
      field="status"
      title={gt({ context: "work item status" })`Status`}
      heading={heading}
      onOpen={preview?.onMore}
    >
      {offered.map((name) => (
        <FilterOption
          key={name}
          label={name}
          mark={marks.get(name)}
          count={counts === null ? undefined : (counts.get(name) ?? 0)}
          selected={selected.includes(name)}
          onSelect={() => onToggle(name)}
        />
      ))}
      {shown?.more && preview !== null ? <MoreOption onSelect={preview.onMore} /> : null}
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
      className="flex min-h-6 w-full items-center gap-1 rounded-md px-2 py-1.5 text-left text-muted-foreground text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={onToggle}
    >
      <FdDisclosureChevron open={open} className="text-current" />
      {children}
    </button>
  );
}

/**
 * The shown sources' versions, read only once the field is shown: selected first, then unreleased
 * by date, released folded. Each level reads one source's versions, so the hooks stay in order.
 * Finding, every match is listed, released ones included.
 */
function VersionOptions({
  environmentId,
  sourceIds,
  versions,
  errors,
  query,
  heading,
  preview,
  selected,
  onToggle,
}: {
  environmentId: EnvironmentId;
  sourceIds: ReadonlyArray<WorkSourceId>;
  versions: ReadonlyArray<WorkVersion>;
  errors: ReadonlyArray<string>;
  query: string;
  heading: boolean;
  preview: Preview | null;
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
        heading={heading}
        preview={preview}
        selected={selected}
        onToggle={onToggle}
      />
    );
  }
  const names = new Set<string>();
  const unique = versions.filter((version) => !names.has(version.name) && names.add(version.name));
  const choices = workVersionFilterChoices(unique, selected);
  const { released } = choices;
  const top = [...choices.selected, ...choices.unreleased];
  const finding = query.trim() !== "";
  const found = [...top, ...released].filter((version) => matches(query, version.name));
  if (heading && finding && found.length === 0) return null;
  const option = (version: WorkVersion) => (
    <FilterOption
      key={version.name}
      label={version.name}
      detail={version.releaseDate ?? undefined}
      selected={selected.includes(version.name)}
      onSelect={() => onToggle(version.name)}
    />
  );
  if (preview !== null) {
    // Selected and coming versions lead, in the order they had as the menu opened; released ones
    // are under "More…".
    const opened = workVersionFilterChoices(unique, preview.applied);
    const ranked = [...opened.selected, ...opened.unreleased];
    const top = ranked.slice(0, PREVIEW_SIZE);
    const shown = [
      ...top,
      ...unique.filter(
        (version) =>
          selected.includes(version.name) && !top.some((each) => each.name === version.name),
      ),
    ];
    return (
      <FilterSection field="version" title={gt`Fix version`} heading onOpen={preview.onMore}>
        {shown.map(option)}
        {ranked.length > top.length || opened.released.length > 0 ? (
          <MoreOption onSelect={preview.onMore} />
        ) : null}
      </FilterSection>
    );
  }
  return (
    <FilterSection field="version" title={gt`Fix version`} heading={heading}>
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

/**
 * The labels the listed items carry, applied ones first, as the label picker lists them. Only a
 * carried label is offered, so a typo cannot filter the list to nothing.
 */
function LabelOptions({
  names,
  query,
  heading,
  preview,
  counts,
  selected,
  onToggle,
}: {
  names: ReadonlyArray<string>;
  query: string;
  heading: boolean;
  preview: Preview | null;
  counts: ReadonlyMap<string, number> | null;
  selected: ReadonlyArray<string>;
  onToggle: (label: string) => void;
}) {
  const gt = useGT();
  const shown = usePreviewed(names, preview, selected);
  if (preview !== null && shown !== null) {
    return (
      <FilterSection field="labels" title={gt`Labels`} heading onOpen={preview.onMore}>
        {shown.shown.map((label) => (
          <FilterOption
            key={label}
            label={label}
            count={counts === null ? undefined : (counts.get(label) ?? 0)}
            selected={selected.includes(label)}
            onSelect={() => onToggle(label)}
          />
        ))}
        {shown.more ? <MoreOption onSelect={preview.onMore} /> : null}
        {shown.shown.length === 0 ? (
          <p className="px-2 py-1.5 text-muted-foreground text-xs">
            <T>No listed item has a label.</T>
          </p>
        ) : null}
      </FilterSection>
    );
  }
  const offered = workLabelChoices({
    carried: names,
    counts,
    applied: selected,
    query,
    create: false,
  }).flatMap((choice) => (choice.kind === "label" ? [choice] : []));
  if (heading && offered.length === 0) return null;
  return (
    <FilterSection field="labels" title={gt`Labels`} heading={heading}>
      {offered.map((choice) => (
        <FilterOption
          key={choice.label}
          label={choice.label}
          count={choice.count}
          selected={choice.applied}
          onSelect={() => onToggle(choice.label)}
        />
      ))}
      {offered.length === 0 && query.trim() === "" ? (
        <p className="px-2 py-1.5 text-muted-foreground text-xs">
          <T>No listed item has a label.</T>
        </p>
      ) : null}
    </FilterSection>
  );
}

/**
 * One chip per filtered field. Its text and chevron open the menu at that field, so a filter is
 * changed where it is shown; its × removes the field's filter.
 */
export function WorkFilterChips({
  filters,
  statusMarks,
  onChange,
  onOpen,
}: {
  filters: WorkListFilters;
  statusMarks?: ReadonlyMap<string, WorkStatusMarkKind> | undefined;
  onChange: (next: WorkListFilters) => void;
  onOpen: (field: WorkFilterField) => void;
}) {
  const gt = useGT();
  const fields: ReadonlyArray<WorkFilterField> = [
    "assignee",
    "type",
    "status",
    "version",
    "labels",
  ];
  const chips = fields.flatMap((field) => {
    const value = appliedSummary(gt, filters, field);
    return value === null
      ? []
      : [
          {
            field,
            text:
              field === "labels"
                ? gt`Label: ${{ value }}`
                : gt`${{ field: fieldTitle(gt, field) }}: ${{ value }}`,
          },
        ];
  });
  if (chips.length === 0) return null;
  const [onlyStatus] = filters.statusNames;
  const statusMark =
    filters.statusNames.length === 1 && onlyStatus !== undefined
      ? statusMarks?.get(onlyStatus)
      : undefined;
  return (
    <ul className="flex flex-wrap items-center gap-1" aria-label={gt`Applied filters`}>
      {chips.map((chip) => (
        <li key={chip.field}>
          <Badge variant="secondary" size="control">
            {chip.field === "status" && statusMark !== undefined ? (
              <WorkStatusMark mark={statusMark} className="size-3" />
            ) : null}
            <button
              type="button"
              className="flex cursor-pointer items-center gap-0.5 rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => onOpen(chip.field)}
            >
              {chip.text}
              <ChevronDownIcon aria-hidden className="opacity-70" />
            </button>
            <button
              type="button"
              aria-label={gt`Remove filter ${{ filter: chip.text }}`}
              className="flex cursor-pointer items-center rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => onChange(withoutField(filters, chip.field))}
            >
              <XIcon aria-hidden />
            </button>
          </Badge>
        </li>
      ))}
    </ul>
  );
}
