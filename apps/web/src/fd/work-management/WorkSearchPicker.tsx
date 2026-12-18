import { CheckIcon, PlusIcon } from "lucide-react";
import {
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useRef,
} from "react";

import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../../components/ui/combobox";

/** One row of a Work picker. Rows come already filtered by the query; the picker orders them. */
export interface WorkPickerRow {
  readonly key: string;
  readonly label: string;
  /** A value the field already has: listed first, with a check. */
  readonly chosen?: boolean | undefined;
  /** Makes something new from the typed text: listed last and never highlighted on its own. */
  readonly create?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly lead?: ReactNode;
  readonly detail?: ReactNode;
}

interface WorkSearchProps<Row extends WorkPickerRow> {
  readonly rows: ReadonlyArray<Row>;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly onPick: (row: Row) => void;
  readonly inputLabel: string;
  readonly placeholder: string;
  /** Said when no row is left, such as "No version matches." */
  readonly empty: string;
  /** Lines under the list, such as a load error. */
  readonly status?: ReactNode;
  readonly onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void;
}

const ordered = <Row extends WorkPickerRow>(rows: ReadonlyArray<Row>): Array<Row> => [
  ...rows.filter((row) => row.chosen && !row.create),
  ...rows.filter((row) => !row.chosen && !row.create),
  ...rows.filter((row) => row.create),
];

/**
 * The Combobox root and input props every Work picker shares. A create row the highlight reached
 * by itself, such as the only row left, waits for an arrow key or the pointer: typed text never
 * applies itself. Enter with nothing highlighted does nothing either.
 */
function usePickerKeys<Row extends WorkPickerRow>(
  rows: ReadonlyArray<Row>,
  onPick: (row: Row) => void,
  onQueryChange: (query: string) => void,
) {
  const highlighted = useRef<Row | null>(null);
  const armed = useRef(false);
  return {
    root: {
      items: rows,
      filteredItems: rows,
      value: null,
      onValueChange: (row: Row | null) => {
        if (row !== null) onPick(row);
      },
      // Typed as a boolean, but the root takes Autocomplete's "always": the first row is
      // highlighted on open as well as while filtering.
      autoHighlight: "always" as unknown as boolean,
      itemToStringLabel: (row: Row) => row.label,
      isItemEqualToValue: (a: Row, b: Row) => a.key === b.key,
      onItemHighlighted: (row: Row | undefined, details: { reason: string }) => {
        highlighted.current = row ?? null;
        if (details.reason === "pointer") armed.current = true;
      },
    },
    input: {
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        armed.current = false;
        onQueryChange(event.target.value);
      },
      onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") armed.current = true;
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        const row = highlighted.current;
        if (row !== null && !(row.create && !armed.current)) return;
        event.preventDefault();
        (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
      },
    },
  };
}

function rowList<Row extends WorkPickerRow>(empty: string) {
  return (
    <>
      <ComboboxEmpty>{empty}</ComboboxEmpty>
      <ComboboxList scrollAreaClassName="max-h-64">
        {(row: Row) => (
          <ComboboxItem
            key={row.key}
            value={row}
            disabled={row.disabled}
            selectedFill={false}
            data-chosen={row.chosen ? true : undefined}
          >
            {row.create ? <PlusIcon aria-hidden className="size-3.5" /> : row.lead}
            <span className="min-w-0 flex-1 truncate">{row.label}</span>
            {row.detail === undefined ? null : (
              <>
                {" "}
                <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                  {row.detail}
                </span>
              </>
            )}
            {row.chosen ? <CheckIcon aria-hidden className="size-4" /> : null}
          </ComboboxItem>
        )}
      </ComboboxList>
    </>
  );
}

/**
 * The searchable list every Work value picker opens from its button: arrow keys move, Enter picks
 * the highlighted row, Escape closes. `stayOpen` keeps it open after a pick, for the next value.
 * `children`, where given, replaces the search and list, such as a form to check a new value.
 */
export function WorkSearchPicker<Row extends WorkPickerRow>({
  trigger,
  triggerContent,
  triggerLabel,
  open,
  onOpenChange,
  stayOpen = false,
  above,
  children,
  ...props
}: WorkSearchProps<Row> & {
  readonly trigger: ReactElement;
  readonly triggerContent: ReactNode;
  /** The button's name, which a combobox does not take from its content. */
  readonly triggerLabel: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly stayOpen?: boolean;
  /** Shown above the search field, such as a choice of what the search is for. */
  readonly above?: ReactNode;
  readonly children?: ReactNode;
}) {
  const keys = usePickerKeys(ordered(props.rows), props.onPick, props.onQueryChange);
  return (
    <Combobox
      {...keys.root}
      open={open}
      onOpenChange={(next, details) => {
        if (!next && stayOpen && details.reason === "item-press") return;
        onOpenChange(next);
      }}
    >
      <ComboboxTrigger render={trigger} aria-label={triggerLabel}>
        {triggerContent}
      </ComboboxTrigger>
      <ComboboxPopup align="start" className="w-64">
        {children ?? (
          <>
            {above}
            <ComboboxSearchInput
              aria-label={props.inputLabel}
              placeholder={props.placeholder}
              value={props.query}
              {...keys.input}
              onPaste={props.onPaste}
            />
            {rowList<Row>(props.empty)}
            {props.status === undefined ? null : <div className="px-3 pb-2">{props.status}</div>}
          </>
        )}
      </ComboboxPopup>
    </Combobox>
  );
}

/** The same list shown in place, as in a dialog: the search field with its rows under it. */
export function WorkSearchList<Row extends WorkPickerRow>({
  beside,
  ...props
}: WorkSearchProps<Row> & {
  /** Shown left of the search field, such as a source select. */
  readonly beside?: ReactNode;
}) {
  const keys = usePickerKeys(ordered(props.rows), props.onPick, props.onQueryChange);
  return (
    <Combobox {...keys.root} inline open>
      <div className="flex gap-2">
        {beside}
        <div className="min-w-0 flex-1">
          <ComboboxInput
            aria-label={props.inputLabel}
            placeholder={props.placeholder}
            value={props.query}
            {...keys.input}
            showTrigger={false}
            autoFocus
          />
        </div>
      </div>
      {rowList<Row>(props.empty)}
      {props.status}
    </Combobox>
  );
}
