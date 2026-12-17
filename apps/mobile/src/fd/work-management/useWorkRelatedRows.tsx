import type {
  WorkItemDetail,
  WorkItemId,
  WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { Alert, Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ListRow } from "../../components/ui/ListRow";
import { m } from "../../i18n/messages";
import { STATUS_LABELS } from "./shared";
import { WorkStatusMark } from "./WorkStatusMark";

/**
 * Blocked by and Blocking, one row per item with its status where the read gave one. A row opens
 * its item; an editable blocker row edits on press and opens from its trailing button, as the
 * Parent row does. Empty relations get no row: one Add parent or blocker row adds them. A hook
 * returning the rows, so `Rows` draws its separator between each.
 */
export function useWorkRelatedRows({
  item,
  workflow = null,
  editable,
  onEdit,
  onOpenItem,
}: {
  item: Pick<WorkItemDetail, "parent" | "blockedBy" | "blocking" | "related">;
  /** The item's source's own statuses, which choose each related item's status mark. */
  workflow?: ReadonlyArray<WorkWorkflowStatus> | null;
  editable: { readonly parent: boolean; readonly blockedBy: boolean };
  onEdit: (field: "parent" | "blockedBy") => void;
  onOpenItem: (itemId: WorkItemId) => void;
}): ReadonlyArray<ReactNode> {
  const gt = useGT();
  const related = new Map((item.related ?? []).map((entry) => [entry.itemId, entry]));
  const row = (label: string, itemId: WorkItemId, edit: (() => void) | undefined) => {
    const entry = related.get(itemId);
    const key = entry?.key ?? itemId;
    const leading =
      entry === undefined ? undefined : (
        <WorkStatusMark
          status={{
            status: entry.status,
            ...(entry.statusName === undefined ? {} : { name: entry.statusName }),
          }}
          workflow={workflow}
          size={20}
        />
      );
    const description =
      entry === undefined ? key : `${key} · ${entry.statusName ?? m(STATUS_LABELS[entry.status])}`;
    const open = () => onOpenItem(itemId);
    return edit ? (
      <ListRow
        key={`${label}:${itemId}`}
        leading={leading}
        label={label}
        description={description}
        onPress={edit}
        meta={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Open ${{ key }} in Work`}
            hitSlop={8}
            onPress={open}
          >
            <SymbolView name="arrow.up.right" size={18} tintColorClassName="text-foreground" />
          </Pressable>
        }
      />
    ) : (
      <ListRow
        key={`${label}:${itemId}`}
        leading={leading}
        label={label}
        description={description}
        onPress={open}
      />
    );
  };

  const addParent = editable.parent && item.parent === null;
  const addBlocker = editable.blockedBy && item.blockedBy.length === 0;
  const add = () => {
    if (!addParent) return onEdit("blockedBy");
    if (!addBlocker) return onEdit("parent");
    Alert.alert(gt`Add parent or blocker`, undefined, [
      { text: gt({ context: "parent work item" })`Parent`, onPress: () => onEdit("parent") },
      { text: gt`Blocked by`, onPress: () => onEdit("blockedBy") },
      { text: gt`Cancel`, style: "cancel" },
    ]);
  };
  const blockedByLabel = gt`Blocked by`;
  const blockingLabel = gt({ context: "work items this one blocks" })`Blocking`;
  return [
    ...item.blockedBy.map((itemId) =>
      row(blockedByLabel, itemId, editable.blockedBy ? () => onEdit("blockedBy") : undefined),
    ),
    ...item.blocking.map((itemId) => row(blockingLabel, itemId, undefined)),
    ...(addParent || addBlocker
      ? [<ListRow key="add" icon="plus" label={gt`Add parent or blocker`} onPress={add} />]
      : []),
  ];
}
