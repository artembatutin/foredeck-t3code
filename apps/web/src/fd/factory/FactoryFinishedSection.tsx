import {
  FACTORY_FINISHED_SHOWN,
  type FactoryFinished,
  type FactoryFinishedOutcome,
  type FactoryFinishedRow,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";
import { CircleSlashIcon, HandIcon } from "lucide-react";

import { PullRequestGlyph } from "../../components/pullRequest/pullRequestIcons";
import { cn } from "../../lib/utils";
import { MenuItem } from "../../components/ui/menu";
import {
  FdExternalLinkIcon,
  FdItemRow,
  FdItemRowGrid,
  FdListSection,
  FdRelativeTime,
  FdRowState,
  type FdTone,
  useFdListCut,
} from "../list-rows";
import { FactoryItemRow, useFactoryOpenItem } from "./FactoryItemRow";

/** A row's project name where the page lists several projects, else undefined. */
export type FactoryProjectOf = (row: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) => string | undefined;

/**
 * What ended in the last day, newest first, cut at a few rows. The heading names the newest merged
 * pull request only while its row is cut off, so it never repeats the row under it.
 */
export function FinishedRecently({
  finished,
  projectOf,
}: {
  finished: FactoryFinished;
  projectOf: FactoryProjectOf;
}) {
  const { shown, cut, more } = useFdListCut(
    finished.rows,
    FACTORY_FINISHED_SHOWN,
    "factory-cut|finished",
  );
  const newestShown = shown.some(
    (row) => row.outcome !== "cancelled" && row.pullRequest !== undefined,
  );
  return (
    <FdListSection
      label={<T>Finished in the last 24 hours</T>}
      secondary={[finished.counts, newestShown ? "" : (finished.newestMerged ?? "")].filter(
        (part) => part !== "",
      )}
      defaultOpen
      keptAs="factory-fold|finished"
    >
      <div className="space-y-1">
        <FinishedRows rows={shown} projectOf={projectOf} />
        {more}
        {cut || finished.truncated === null ? null : (
          <p className="px-3 text-muted-foreground text-xs">{finished.truncated}</p>
        )}
      </div>
    </FdListSection>
  );
}

const OUTCOME_MARK: Record<FactoryFinishedOutcome, { icon: typeof HandIcon; className: string }> = {
  merged: { icon: PullRequestGlyph.merged, className: "text-success-foreground" },
  mergedByHand: { icon: HandIcon, className: "text-success-foreground" },
  cancelled: { icon: CircleSlashIcon, className: "text-muted-foreground" },
};

const OUTCOME_TONE = {
  merged: "success",
  mergedByHand: "success",
  cancelled: "neutral",
} as const satisfies Record<FactoryFinishedOutcome, FdTone>;

function FinishedRows({
  rows,
  projectOf,
}: {
  rows: ReadonlyArray<FactoryFinishedRow>;
  projectOf: FactoryProjectOf;
}) {
  const openItem = useFactoryOpenItem();
  return (
    <FdItemRowGrid>
      {rows.map((row) => {
        const open = () => openItem(row.environmentId, row.projectId, { ref: row.itemRef });
        const project = projectOf(row);
        const state = (
          <FdRowState
            tone={OUTCOME_TONE[row.outcome]}
            phrase={row.outcomeLabel}
            reason={row.note}
            link={
              row.pullRequest === undefined ? null : (
                <a
                  href={row.pullRequest.url}
                  target="_blank"
                  rel="noreferrer"
                  className="tabular-nums underline-offset-2 hover:text-foreground hover:underline"
                >
                  #{row.pullRequest.number}
                </a>
              )
            }
          />
        );
        if (row.item !== undefined) {
          return (
            <FactoryItemRow
              key={row.key}
              environmentId={row.environmentId}
              projectId={row.projectId}
              item={row.item}
              project={project}
              state={state}
              time={row.endedAt}
              listItem={{ "data-outcome": row.outcome }}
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
        return (
          <div
            key={row.key}
            role="listitem"
            data-outcome={row.outcome}
            className="col-span-full grid grid-cols-subgrid"
          >
            <FdItemRow
              glyph={<mark.icon aria-hidden className={cn("size-3.5", mark.className)} />}
              reference={row.itemKey}
              title={
                row.outcome === "cancelled" ? (
                  <span className="text-muted-foreground">{row.title}</span>
                ) : (
                  row.title
                )
              }
              cells={{
                delivery: state,
                project: project === undefined ? null : <span className="truncate">{project}</span>,
                updated: <FdRelativeTime short at={row.endedAt} className="pointer-events-auto" />,
              }}
              onSelect={open}
            />
          </div>
        );
      })}
    </FdItemRowGrid>
  );
}
