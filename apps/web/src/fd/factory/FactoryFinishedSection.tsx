import {
  FACTORY_FINISHED_SHOWN,
  type FactoryFinished,
  type FactoryFinishedOutcome,
  type FactoryFinishedRow,
} from "@t3tools/client-runtime/fd/factory";
import { useNavigate } from "@tanstack/react-router";
import { T, Var } from "gt-react";
import { CircleSlashIcon, HandIcon } from "lucide-react";
import { Fragment, useState } from "react";

import { PullRequestGlyph } from "../../components/pullRequest/pullRequestIcons";
import { cn } from "../../lib/utils";
import { MenuItem } from "../../components/ui/menu";
import {
  FD_TONE_MARK,
  FdExternalLinkIcon,
  FdListRow,
  FdListRowGrid,
  FdListSection,
  type FdTone,
} from "../list-rows";
import { FactoryItemRow } from "./FactoryItemRow";
import { factoryFleetRowTarget, factoryPageItemTarget } from "./fleetView";

/**
 * What ended in the last day, newest first, cut at a few rows with "Show all". The heading names
 * the newest merged pull request only while its row is folded behind "Show all", so it never
 * repeats the row under it.
 */
export function FinishedRecently({ finished }: { finished: FactoryFinished }) {
  const [all, setAll] = useState(false);
  const rows = all ? finished.rows : finished.rows.slice(0, FACTORY_FINISHED_SHOWN);
  const hidden = finished.rows.length - rows.length;
  const newestShown = rows.some(
    (row) => row.outcome !== "cancelled" && row.pullRequest !== undefined,
  );
  return (
    <FdListSection
      label={<T>Finished in the last 24 hours</T>}
      secondary={[finished.counts, newestShown ? "" : (finished.newestMerged ?? "")].filter(
        (part) => part !== "",
      )}
    >
      <div className="space-y-1">
        <FinishedRows rows={rows} />
        {hidden > 0 ? (
          <button
            type="button"
            className="w-full cursor-pointer rounded-md px-3 py-1.5 text-left text-muted-foreground text-xs transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => setAll(true)}
          >
            <T>
              Show all <Var>{finished.rows.length}</Var>
            </T>
          </button>
        ) : finished.truncated === null ? null : (
          <p className="px-3 text-muted-foreground text-xs">{finished.truncated}</p>
        )}
      </div>
    </FdListSection>
  );
}

const OUTCOME_MARK: Record<FactoryFinishedOutcome, { icon: typeof HandIcon; className: string }> = {
  merged: { icon: PullRequestGlyph.merged, className: "text-success-foreground" },
  mergedByHand: { icon: HandIcon, className: "text-success-foreground" },
  cancelled: { icon: CircleSlashIcon, className: "text-muted-foreground/70" },
};

const OUTCOME_TONE = {
  merged: "success",
  mergedByHand: "success",
  cancelled: "neutral",
} as const satisfies Record<FactoryFinishedOutcome, FdTone>;

function FinishedRows({ rows }: { rows: ReadonlyArray<FactoryFinishedRow> }) {
  const navigate = useNavigate();
  // Slots one width down the list, so every row's delivery starts in the same place.
  const prioritySlot = rows.some(({ item }) => item?.priority != null);
  const assigneeSlot = rows.some(({ item }) => item?.assignee != null);
  return (
    <FdListRowGrid>
      {rows.map((row) => {
        const open = () => void navigate(factoryPageItemTarget(factoryFleetRowTarget(row)));
        if (row.item !== undefined) {
          const tone = OUTCOME_TONE[row.outcome];
          return (
            <FactoryItemRow
              key={row.key}
              environmentId={row.environmentId}
              projectId={row.projectId}
              item={row.item}
              tone={tone}
              prioritySlot={prioritySlot}
              assigneeSlot={assigneeSlot}
              listItem={{ "data-outcome": row.outcome }}
              delivery={
                <>
                  <span className={cn("shrink-0 font-medium", FD_TONE_MARK[tone].text)}>
                    {row.outcomeLabel}
                  </span>
                  <span className="min-w-0 truncate">
                    <FinishedMeta row={row} />
                  </span>
                </>
              }
              renderMenuItems={() => (
                <>
                  {row.pullRequest === undefined ? null : (
                    <MenuItem
                      render={<a href={row.pullRequest.url} target="_blank" rel="noreferrer" />}
                    >
                      <T>Open pull request</T>
                      <FdExternalLinkIcon />
                    </MenuItem>
                  )}
                  <MenuItem onClick={open}>
                    <T>Open item</T>
                  </MenuItem>
                </>
              )}
              onOpen={open}
            />
          );
        }
        const mark = OUTCOME_MARK[row.outcome];
        const cancelled = row.outcome === "cancelled";
        return (
          <div
            key={row.key}
            role="listitem"
            data-outcome={row.outcome}
            className="col-span-full grid grid-cols-subgrid"
          >
            <FdListRow
              linkedMeta
              glyph={
                <mark.icon
                  role="img"
                  aria-label={row.outcomeLabel}
                  className={cn("size-3.5", mark.className)}
                />
              }
              reference={row.itemKey}
              title={
                <span className={cancelled ? "text-muted-foreground" : undefined}>{row.title}</span>
              }
              meta={<FinishedMeta row={row} />}
              onSelect={open}
              aside={{}}
            />
          </div>
        );
      })}
    </FdListRowGrid>
  );
}

function FinishedMeta({ row }: { row: FactoryFinishedRow }) {
  return row.meta.map((part, index) => (
    <Fragment key={part.text}>
      {index === 0 ? null : " · "}
      {part.url === undefined ? (
        part.text
      ) : (
        <a
          href={part.url}
          target="_blank"
          rel="noreferrer"
          className="tabular-nums underline-offset-2 hover:text-foreground hover:underline"
        >
          {part.text}
        </a>
      )}
    </Fragment>
  ));
}
