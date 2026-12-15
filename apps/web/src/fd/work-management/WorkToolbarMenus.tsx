import { WORK_SORTS, type WorkSort } from "@t3tools/client-runtime/fd/work-management";
import { useGT, useMessages } from "gt-react";
import { ArrowUpDownIcon, ChevronDownIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";

/** The list's order as a menu whose button names the order chosen. */
export function WorkSortMenu({
  sort,
  onSort,
}: {
  readonly sort: WorkSort;
  readonly onSort: (sort: WorkSort) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const current = messages(WORK_SORTS.find((entry) => entry.value === sort)!.label);
  const label = gt({ context: "how the work list is ordered" })`Sort: ${{ sort: current }}`;
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={<Button size="sm" variant="outline" aria-label={label} data-work-sort />}
            />
          }
        >
          <ArrowUpDownIcon aria-hidden />
          <span className="@max-[38rem]/work-toolbar:hidden">{current}</span>
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        <MenuRadioGroup
          value={sort}
          onValueChange={(value) => {
            const next = WORK_SORTS.find((entry) => entry.value === value)?.value;
            if (next !== undefined) onSort(next);
          }}
        >
          {WORK_SORTS.map((entry) => (
            <MenuRadioItem key={entry.value} value={entry.value}>
              {messages(entry.label)}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

const ALL_SOURCES = "all";

/** Narrows the list to one source; a button of the toolbar's height and shape. */
export function WorkSourceMenu({
  sources,
  source,
  onSource,
}: {
  readonly sources: ReadonlyArray<{ readonly sourceId: string; readonly label: string }>;
  readonly source: string | undefined;
  readonly onSource: (source: string | undefined) => void;
}) {
  const gt = useGT();
  const current = sources.find((entry) => entry.sourceId === source)?.label ?? gt`All sources`;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="sm"
            variant="outline"
            className="max-w-44 min-w-0 shrink"
            aria-label={gt({ context: "work source filter" })`Source: ${{ source: current }}`}
          />
        }
      >
        <span className="min-w-0 truncate">{current}</span>
        <ChevronDownIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuRadioGroup
          value={source ?? ALL_SOURCES}
          onValueChange={(value) => onSource(value === ALL_SOURCES ? undefined : (value as string))}
        >
          <MenuRadioItem value={ALL_SOURCES}>{gt`All sources`}</MenuRadioItem>
          {sources.map((entry) => (
            <MenuRadioItem key={entry.sourceId} value={entry.sourceId}>
              {entry.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
