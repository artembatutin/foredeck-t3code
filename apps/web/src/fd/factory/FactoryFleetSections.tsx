import type { FactoryFleetGroups } from "@t3tools/client-runtime/fd/factory";
import { T } from "gt-react";
import { type ReactNode, useId } from "react";

/**
 * The fleet under two headings, the deliveries waiting on their owner first; a heading with no
 * rows under it is left out.
 */
export function FactoryFleetSections<Row extends { readonly key: string }>({
  groups,
  renderRow,
}: {
  groups: FactoryFleetGroups<Row>;
  renderRow: (row: Row) => ReactNode;
}) {
  return (
    <>
      {groups.needsYou.length > 0 ? (
        <FleetSection heading={<T>Needs you</T>} rows={groups.needsYou} renderRow={renderRow} />
      ) : null}
      {groups.running.length > 0 ? (
        <FleetSection heading={<T>Running</T>} rows={groups.running} renderRow={renderRow} />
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
      <div className="space-y-0.5" role="list">
        {rows.map((row) => (
          <div key={row.key} role="listitem">
            {renderRow(row)}
          </div>
        ))}
      </div>
    </section>
  );
}
