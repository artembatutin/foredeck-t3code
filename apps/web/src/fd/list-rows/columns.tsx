import { useGT } from "gt-react";
import { Columns3Icon } from "lucide-react";
import * as Schema from "effect/Schema";
import { createContext, type ReactNode, use, useSyncExternalStore } from "react";

import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuTrigger,
} from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { subscribeLocalStorageKey, writeLocalStorageValue } from "../../hooks/useLocalStorage";

/**
 * The columns of an item row's second line, in the order they are drawn. Each has a fixed width
 * but the last, the labels, which take what is left: so a column starts at the same place in
 * every row of a page, whatever the row's move and menu take beside it.
 */
export const FD_LIST_COLUMNS = [
  "status",
  "priority",
  "assignee",
  "delivery",
  "updated",
  "labels",
] as const;
export type FdListColumn = (typeof FD_LIST_COLUMNS)[number];

const TRACKS = {
  status: "7rem",
  priority: "6rem",
  assignee: "9rem",
  delivery: "9rem",
  updated: "5.5rem",
  labels: "minmax(0,1fr)",
} as const satisfies Record<FdListColumn, string>;

/**
 * Factory's own rows say a delivery's pipeline, pull request and times, which take what room there
 * is after the labels' first chips.
 */
const WIDE_TRACKS = {
  ...TRACKS,
  delivery: "minmax(13rem,28rem)",
  labels: "minmax(5rem,1fr)",
} as const satisfies Record<FdListColumn, string>;

const STORAGE_KEY = "t3code:fd-list-hidden-columns";
const HiddenColumns = Schema.Array(Schema.Literals(FD_LIST_COLUMNS));
const NONE_HIDDEN: ReadonlyArray<FdListColumn> = [];

// Rows are also drawn where there is no window, as in a test renderer; nothing is hidden there.
const subscribe = (onChange: () => void) =>
  typeof window === "undefined" ? () => undefined : subscribeLocalStorageKey(STORAGE_KEY, onChange);

const readStored = (): string | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
};

const hiddenColumns = (stored: string | null): ReadonlyArray<FdListColumn> => {
  if (stored === null) return NONE_HIDDEN;
  try {
    const value: unknown = JSON.parse(stored);
    return Array.isArray(value) ? FD_LIST_COLUMNS.filter((column) => value.includes(column)) : [];
  } catch {
    return NONE_HIDDEN;
  }
};

/**
 * The columns this device hides, one choice for Work's list and Factory's. Hidden ones are stored
 * rather than shown ones, so a column added later shows without anyone turning it on.
 */
function useFdListColumns() {
  const hidden = hiddenColumns(useSyncExternalStore(subscribe, readStored, () => null));
  return {
    shows: (column: FdListColumn) => !hidden.includes(column),
    toggle: (column: FdListColumn) =>
      writeLocalStorageValue(
        STORAGE_KEY,
        hidden.includes(column) ? hidden.filter((entry) => entry !== column) : [...hidden, column],
        NONE_HIDDEN,
        HiddenColumns,
      ),
  };
}

function useColumnNames(): Record<FdListColumn, string> {
  const gt = useGT();
  return {
    status: gt({ context: "work item status field" })`Status`,
    priority: gt({ context: "work item priority field" })`Priority`,
    assignee: gt({ context: "work item assignee field" })`Assignee`,
    labels: gt({ context: "work item labels field" })`Labels`,
    delivery: gt({ context: "column that says how far Factory is with a work item" })`Delivery`,
    updated: gt({ context: "column that says when a work item last changed" })`Updated`,
  };
}

const FdListTableContext = createContext<{
  readonly columns: ReadonlyArray<FdListColumn>;
  readonly template: string;
} | null>(null);

/** The table the row is in: its columns in order and their tracks; null outside one. */
export const useFdListTable = () => use(FdListTableContext);

/**
 * A page's item lists as one table: every row in it lays its second line on the same tracks, so
 * the columns run down the page's sections. A narrow page's rows wrap their cells instead.
 */
export function FdListTable({
  wideDelivery = false,
  without,
  children,
}: {
  wideDelivery?: boolean;
  /** Columns the page has nothing to say in. */
  without?: ReadonlyArray<FdListColumn> | undefined;
  children: ReactNode;
}) {
  const shown = useFdListColumns();
  const columns = FD_LIST_COLUMNS.filter(
    (column) => shown.shows(column) && without?.includes(column) !== true,
  );
  const template = columns.map((column) => (wideDelivery ? WIDE_TRACKS : TRACKS)[column]).join(" ");
  return <FdListTableContext value={{ columns, template }}>{children}</FdListTableContext>;
}

/** Picks the columns the rows show, as an icon menu that stays open while columns are ticked. */
export function FdListColumnsMenu({
  variant = "outline",
  without,
}: {
  variant?: "outline" | "ghost";
  /** The columns the page's `FdListTable` leaves out, which it does not offer either. */
  without?: ReadonlyArray<FdListColumn> | undefined;
}) {
  const gt = useGT();
  const columns = useFdListColumns();
  const names = useColumnNames();
  const label = gt`Columns`;
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button size="icon-sm" variant={variant} aria-label={label} data-fd-list-columns />
              }
            />
          }
        >
          <Columns3Icon aria-hidden />
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        <MenuGroup>
          <MenuGroupLabel>{gt`Columns`}</MenuGroupLabel>
          {FD_LIST_COLUMNS.filter((column) => without?.includes(column) !== true).map((column) => (
            <MenuCheckboxItem
              key={column}
              checked={columns.shows(column)}
              closeOnClick={false}
              onCheckedChange={() => columns.toggle(column)}
            >
              {names[column]}
            </MenuCheckboxItem>
          ))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
