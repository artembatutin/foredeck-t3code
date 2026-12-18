import type { FactoryFleetGroups } from "@t3tools/client-runtime/fd/factory";
import { T } from "gt-react";
import { Fragment, type ReactNode } from "react";

import { FdItemRowGrid, FdListSection } from "../list-rows";

/**
 * The fleet under two counted headings, the deliveries waiting on their owner first; a heading
 * with no rows under it is left out. Each heading's rows share one grid, so their asides line up.
 */
export function FactoryFleetSections<Row extends { readonly key: string }>({
  groups,
  renderRow,
}: {
  groups: FactoryFleetGroups<Row>;
  /** One list item spanning the grid's columns, as `FactoryFleetListRow` draws it. */
  renderRow: (row: Row) => ReactNode;
}) {
  return (
    <>
      {groups.needsYou.length > 0 ? (
        <FleetSection
          keptAs="factory-fold|needsYou"
          label={<T>Needs you</T>}
          rows={groups.needsYou}
          renderRow={renderRow}
        />
      ) : null}
      {groups.running.length > 0 ? (
        <FleetSection
          keptAs="factory-fold|running"
          label={<T>Running</T>}
          rows={groups.running}
          renderRow={renderRow}
        />
      ) : null}
    </>
  );
}

function FleetSection<Row extends { readonly key: string }>({
  keptAs,
  label,
  rows,
  renderRow,
}: {
  keptAs: string;
  label: ReactNode;
  rows: ReadonlyArray<Row>;
  renderRow: (row: Row) => ReactNode;
}) {
  return (
    <FdListSection label={label} count={rows.length} defaultOpen keptAs={keptAs}>
      <FdItemRowGrid>
        {rows.map((row) => (
          <Fragment key={row.key}>{renderRow(row)}</Fragment>
        ))}
      </FdItemRowGrid>
    </FdListSection>
  );
}
