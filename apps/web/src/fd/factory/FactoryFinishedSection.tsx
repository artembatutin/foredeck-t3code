import type { FactoryFinished, FactoryFinishedRow } from "@t3tools/client-runtime/fd/factory";
import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { FactoryIcon } from "lucide-react";
import { useState } from "react";

import { FdFold, FdListRow, FdListSection } from "../list-rows";
import { FactoryStatusBadge } from "./FactoryStatusBadge";
import { factoryFleetRowTarget } from "./fleetView";

/**
 * What ended in the last day: its counts and the newest merged pull request beside the heading,
 * what did not merge listed, and what merged folded under it. The note that the list is cut comes
 * at the end of the opened list. Each row opens its item in Work.
 */
export function FinishedRecently({ finished }: { finished: FactoryFinished }) {
  const [open, setOpen] = useState(false);
  const truncated =
    finished.truncated === null ? null : (
      <p className="px-3 text-muted-foreground text-xs">{finished.truncated}</p>
    );
  return (
    <FdListSection
      label={<T>Finished in the last 24 hours</T>}
      secondary={[finished.counts, finished.newestMerged ?? ""].filter((part) => part !== "")}
    >
      <div className="space-y-1">
        {finished.notMerged.length > 0 ? <FinishedRows rows={finished.notMerged} /> : null}
        {finished.merged.length > 0 ? (
          <FdFold inset summary={<T>What merged</T>} open={open} onOpenChange={setOpen}>
            <div className="space-y-1 pt-1">
              <FinishedRows rows={finished.merged} />
              {truncated}
            </div>
          </FdFold>
        ) : (
          truncated
        )}
      </div>
    </FdListSection>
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
