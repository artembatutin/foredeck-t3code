import { type FactoryFleetRow, factoryFleetRowSince } from "@t3tools/client-runtime/fd/factory";
import { FactoryIcon } from "lucide-react";

import { FdItemRow, FdRelativeTime } from "../list-rows";
import { FactoryRowMenuButton, useFactoryFleetRowActions } from "./FactoryFleetRowMenu";
import { FactoryItemRow } from "./FactoryItemRow";
import { useFactoryDeliveryRow } from "./useFactoryDeliveryRow";

/**
 * A Factory view row of an active delivery: its Work item as `FactoryItemRow` draws it, with the
 * delivery's state and move, and its other moves last in the row's menu.
 */
export function FactoryFleetListRow({
  row,
  project,
  onOpen,
}: {
  row: FactoryFleetRow;
  /** Its project, where the page lists several. */
  project?: string | undefined;
  onOpen: () => void;
}) {
  const { state, move, below, connected, setError } = useFactoryDeliveryRow({ row, onOpen });
  const actions = useFactoryFleetRowActions({ row, connected, onOpen, onError: setError });
  const since = factoryFleetRowSince(row);
  if (row.item === undefined) {
    return (
      <div
        role="listitem"
        data-delivery={row.key}
        className="group/work-item col-span-full grid grid-cols-subgrid"
      >
        <FdItemRow
          glyph={<FactoryIcon aria-hidden className="size-4" />}
          reference={row.itemKey}
          title={row.title}
          cells={{
            delivery: state,
            project: project === undefined ? null : <span className="truncate">{project}</span>,
            updated: <FdRelativeTime short at={since} className="pointer-events-auto" />,
          }}
          onSelect={onOpen}
          move={move}
          menu={<FactoryRowMenuButton label={row.itemKey ?? row.title} items={actions.items} />}
        />
        {below}
        {actions.dialogs}
      </div>
    );
  }
  return (
    <FactoryItemRow
      environmentId={row.environmentId}
      projectId={row.projectId}
      item={row.item}
      project={project}
      state={state}
      time={since}
      move={move}
      renderMenuItems={() => actions.items}
      onOpen={onOpen}
      listItem={{ "data-delivery": row.key }}
    >
      {below}
      {actions.dialogs}
    </FactoryItemRow>
  );
}
