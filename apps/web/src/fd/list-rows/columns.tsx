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

/** What an item row's second line holds, in the order drawn. Each can be turned off. */
export const FD_LIST_COLUMNS = [
  "delivery",
  "project",
  "priority",
  "assignee",
  "labels",
  "updated",
] as const;
export type FdListColumn = (typeof FD_LIST_COLUMNS)[number];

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
    delivery: gt({ context: "column that says what is happening with a work item" })`State`,
    project: gt({ context: "column that says which project a work item is in" })`Project`,
    priority: gt({ context: "work item priority field" })`Priority`,
    assignee: gt({ context: "work item assignee field" })`Assignee`,
    labels: gt({ context: "work item labels field" })`Labels`,
    updated: gt({ context: "column that says when a work item last changed" })`Updated`,
  };
}

const FdListTableContext = createContext<ReadonlyArray<FdListColumn>>(FD_LIST_COLUMNS);

/** The columns the rows of the page show, in order. */
export const useFdListTable = () => use(FdListTableContext);

/** Gives a page's item rows one set of columns: those this device shows, less `without`. */
export function FdListTable({
  without,
  children,
}: {
  /** Columns the page has nothing to say in. */
  without?: ReadonlyArray<FdListColumn> | undefined;
  children: ReactNode;
}) {
  const shown = useFdListColumns();
  return (
    <FdListTableContext
      value={FD_LIST_COLUMNS.filter(
        (column) => shown.shows(column) && without?.includes(column) !== true,
      )}
    >
      {children}
    </FdListTableContext>
  );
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
