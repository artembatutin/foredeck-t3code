import type { FactoryFinished, FactoryFinishedRow } from "@t3tools/client-runtime/fd/factory";
import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { ChevronRightIcon, FactoryIcon } from "lucide-react";
import { useId, useState } from "react";

import { FdListRow } from "../list-rows";
import { FACTORY_SECTION_HEADING } from "./FactoryFleetSections";
import { FactoryStatusBadge } from "./FactoryStatusBadge";
import { factoryFleetRowTarget } from "./fleetView";

/**
 * What ended in the last day under one heading line: its counts, the newest merged pull request
 * and, when anything merged, the fold of what merged. What did not merge is always shown; the
 * note that the list is cut comes at the end of the opened list. Each row opens its item in Work.
 */
export function FinishedRecently({ finished }: { finished: FactoryFinished }) {
  const headingId = useId();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const foldable = finished.merged.length > 0;
  const heading = (
    <>
      <T>Finished in the last 24 hours</T>
      {finished.counts === "" ? null : (
        <span className="min-w-0 truncate font-normal text-muted-foreground tabular-nums">
          · {finished.counts}
        </span>
      )}
      {finished.newestMerged === null ? null : (
        <span className="min-w-0 truncate font-normal text-muted-foreground tabular-nums">
          · {finished.newestMerged}
        </span>
      )}
    </>
  );
  return (
    <section className="space-y-1" aria-labelledby={headingId}>
      <h2 id={headingId} className={FACTORY_SECTION_HEADING}>
        {foldable ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(!open)}
            className="group/finished flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {heading}
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground group-aria-expanded/finished:rotate-90"
            />
          </button>
        ) : (
          heading
        )}
      </h2>
      {finished.notMerged.length > 0 ? <FinishedRows rows={finished.notMerged} /> : null}
      {open ? (
        <div id={listId}>
          <FinishedRows rows={finished.merged} />
        </div>
      ) : null}
      {finished.truncated !== null && (open || !foldable) ? (
        <p className="px-3 text-muted-foreground text-xs">{finished.truncated}</p>
      ) : null}
    </section>
  );
}

function FinishedRows({ rows }: { rows: ReadonlyArray<FactoryFinishedRow> }) {
  const navigate = useNavigate();
  return (
    <div className="space-y-0.5" role="list">
      {rows.map((row) => (
        <div key={row.key} role="listitem">
          <FdListRow
            glyph={<FactoryIcon aria-hidden className="size-4" />}
            reference={row.itemKey}
            title={row.title}
            status={<FactoryStatusBadge presentation={row.presentation} />}
            meta={row.meta}
            onSelect={() => void navigate(factoryFleetRowTarget(row))}
          />
        </div>
      ))}
    </div>
  );
}
