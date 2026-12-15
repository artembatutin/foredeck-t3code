import { workItemLinkTarget, workRowMeta } from "@t3tools/client-runtime/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import {
  type WorkItemRef,
  type WorkItemSummary,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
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
  readonly people: () => ReadonlyArray<Pick<WorkItemSummary, "ref" | "assignee" | "labels">>;
  readonly onStale: () => void;
  /** Opens an item beside the screen's rows, where a status move's panel can finish it. */
  readonly openItem: (
    environmentId: EnvironmentId,
    projectId: ProjectId,
    item: { readonly ref: WorkItemRef },
  ) => void;
  /** The item open beside the rows, whose row is marked. */
  readonly open?: { readonly environmentId: EnvironmentId; readonly ref: WorkItemRef } | undefined;
}

const FactoryRowEditingContext = createContext<FactoryRowEditing | null>(null);

/** Shares one screen's edits with its rows, so an edit shows at once and a failure says why. */
export function FactoryRowEditingProvider({
  people,
  onStale,
  openItem,
  open,
  children,
}: Omit<FactoryRowEditing, "quickEdits"> & { children: ReactNode }) {
  const quickEdits = useWorkRowQuickEdits({ onStale });
  return (
    <FactoryRowEditingContext.Provider value={{ quickEdits, people, onStale, openItem, open }}>
      {children}
    </FactoryRowEditingContext.Provider>
  );
}

const useFactoryRowEditing = (): FactoryRowEditing => {
  const editing = useContext(FactoryRowEditingContext);
  if (editing === null) throw new Error("A Factory item row needs a FactoryRowEditingProvider.");
  return editing;
};

/**
 * Opens an item from a Factory row: beside the rows where the screen holds an item panel, and in
 * the Work page, with a way back, where it does not.
 */
export function useFactoryOpenItem(): FactoryRowEditing["openItem"] {
  const editing = useContext(FactoryRowEditingContext);
  const navigate = useNavigate();
  return (
    editing?.openItem ??
    ((environmentId, projectId, item) => {
      const target = workItemLinkTarget({ environmentId, projectId, ref: item.ref });
      void navigate({ ...target, search: { ...target.search, back: true } });
    })
  );
}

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
        selected={
          editing.open !== undefined &&
          editing.open.environmentId === environmentId &&
          workItemRefString(editing.open.ref) === workItemRefString(item.ref)
        }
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
