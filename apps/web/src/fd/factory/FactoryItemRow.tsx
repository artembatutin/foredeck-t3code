import { workRowMeta } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useMessages } from "gt-react";
import { createContext, type ReactNode, useContext } from "react";

import type { FdTone } from "../list-rows";
import {
  useWorkItemListRow,
  useWorkItemRowEdit,
  useWorkRowQuickEdits,
  WorkItemListRowView,
} from "../work-management";

/** What every Factory row edits its item through: one screen's edits, people and refresh. */
interface FactoryRowEditing {
  readonly quickEdits: ReturnType<typeof useWorkRowQuickEdits>;
  /** The screen's items, whose assignees the picker suggests. */
  readonly people: () => ReadonlyArray<Pick<WorkItemSummary, "ref" | "assignee">>;
  readonly onStale: () => void;
  /** Opens an item in Work, where a status move needs its panel to finish. */
  readonly openItem: (
    environmentId: EnvironmentId,
    projectId: ProjectId,
    item: WorkItemSummary,
  ) => void;
}

const FactoryRowEditingContext = createContext<FactoryRowEditing | null>(null);

/** Shares one screen's edits with its rows, so an edit shows at once and a failure says why. */
export function FactoryRowEditingProvider({
  people,
  onStale,
  openItem,
  children,
}: Omit<FactoryRowEditing, "quickEdits"> & { children: ReactNode }) {
  const quickEdits = useWorkRowQuickEdits({ onStale });
  return (
    <FactoryRowEditingContext.Provider value={{ quickEdits, people, onStale, openItem }}>
      {children}
    </FactoryRowEditingContext.Provider>
  );
}

const useFactoryRowEditing = (): FactoryRowEditing => {
  const editing = useContext(FactoryRowEditingContext);
  if (editing === null) throw new Error("A Factory item row needs a FactoryRowEditingProvider.");
  return editing;
};

/** The labels Factory shows as its own state: a row under Up next is queued already. */
const OWNED_LABELS: ReadonlyArray<string> = [FACTORY_AUTOPILOT_LABEL];

/**
 * A Factory row of a Work item, drawn and edited as Work's own row is, its Factory moves last in
 * its menu. The delivery's state follows the item's priority (`delivery`, `deliveryBelow`) and
 * tones the glyph; `children` sit under the row.
 */
export function FactoryItemRow({
  environmentId,
  projectId,
  item,
  tone,
  place,
  delivery,
  deliveryBelow,
  move,
  renderMenuItems,
  prioritySlot,
  assigneeSlot,
  onOpen,
  listItem,
  children,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  item: WorkItemSummary;
  tone?: FdTone | null | undefined;
  place?: ReactNode;
  delivery?: ReactNode;
  deliveryBelow?: ReactNode;
  move?: ReactNode;
  /** The row's own moves, drawn only while its menu is open. */
  renderMenuItems?: () => ReactNode;
  prioritySlot?: boolean | undefined;
  assigneeSlot?: boolean | undefined;
  onOpen: () => void;
  /** Data attributes for the row's list item. */
  listItem?: Readonly<Record<`data-${string}`, string>>;
  children?: ReactNode;
}) {
  const messages = useMessages();
  const editing = useFactoryRowEditing();
  const shown = editing.quickEdits.shown(item);
  const { edit, workflow } = useWorkItemRowEdit({
    environmentId,
    projectId,
    item: shown,
    quickEdits: editing.quickEdits,
    people: editing.people,
    onStale: editing.onStale,
    openItem: (target) => editing.openItem(environmentId, projectId, target),
  });
  const row = useWorkItemListRow({
    environmentId,
    item: shown,
    edit,
    menuItems: renderMenuItems,
  });
  return (
    <div
      {...listItem}
      {...row.listItemProps}
      role="listitem"
      className="group/work-item col-span-full grid grid-cols-subgrid"
    >
      <WorkItemListRowView
        edits={row.edits}
        item={shown}
        tone={tone}
        place={place}
        statusWorkflow={workflow}
        metaParts={workRowMeta(
          { item: shown, sourceLabel: "", sourceCount: 1, ownedLabels: OWNED_LABELS },
          messages,
        )}
        priorityScheme={edit.priorities}
        prioritySlot={prioritySlot ?? false}
        assigneeSlot={assigneeSlot ?? false}
        delivery={delivery}
        deliveryBelow={deliveryBelow}
        move={move}
        onOpen={onOpen}
      />
      {children}
      {row.menu}
    </div>
  );
}
