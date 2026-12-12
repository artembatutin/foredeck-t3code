import type { FactoryFleetGroups } from "@t3tools/client-runtime/fd/factory";
import { T } from "gt-react";
import { type ReactNode, useId } from "react";

import { FdListRowGrid, FdListRowGridItem } from "../list-rows";

/** Which heading a row is under; a row leaves out what its heading already says. */
export type FactoryFleetSection = keyof FactoryFleetGroups<unknown>;

/**
 * The fleet under two headings, the deliveries waiting on their owner first; a heading with no
 * rows under it is left out. Each heading's rows share one grid, so their asides line up.
 */
export function FactoryFleetSections<Row extends { readonly key: string }>({
  groups,
  renderRow,
}: {
  groups: FactoryFleetGroups<Row>;
  renderRow: (row: Row, section: FactoryFleetSection) => ReactNode;
}) {
  return (
    <>
      {groups.needsYou.length > 0 ? (
        <FleetSection
          heading={<T>Needs you</T>}
          rows={groups.needsYou}
          renderRow={(row) => renderRow(row, "needsYou")}
        />
      ) : null}
      {groups.running.length > 0 ? (
        <FleetSection
          heading={<T>Running</T>}
          rows={groups.running}
          renderRow={(row) => renderRow(row, "running")}
        />
      ) : null}
    </>
  );
}

function FleetSection<Row extends { readonly key: string }>({
  heading,
  rows,
  renderRow,
}: {
  heading: ReactNode;
  rows: ReadonlyArray<Row>;
  renderRow: (row: Row) => ReactNode;
}) {
  const headingId = useId();
  return (
    <section className="space-y-1" aria-labelledby={headingId}>
      <h2
        id={headingId}
        className="flex min-w-0 items-center gap-1.5 px-3 font-medium text-muted-foreground text-xs"
      >
        {heading}
        <span className="tabular-nums">· {rows.length}</span>
      </h2>
      <FdListRowGrid>
        {rows.map((row) => (
          <FdListRowGridItem key={row.key}>{renderRow(row)}</FdListRowGridItem>
        ))}
      </FdListRowGrid>
    </section>
  );
}
