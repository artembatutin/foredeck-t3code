import type {
  WorkItemDetail,
  WorkItemId,
  WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";
import { useGT } from "gt-react-native";
import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { WorkStatusMark } from "./WorkStatusMark";

/**
 * The item's Parent row, absent without a parent. With a parent summary it shows key and title, and opens the parent:
 * in Work when the item's source holds it, else by its URL. An editable row edits on press and
 * opens from its trailing button.
 */
export function WorkParentRow({
  item,
  workflow = null,
  editable,
  onEdit,
  onOpenItem,
}: {
  item: Pick<WorkItemDetail, "parent" | "parentSummary">;
  /** The item's source's own statuses, which choose the parent's status mark. */
  workflow?: ReadonlyArray<WorkWorkflowStatus> | null;
  editable: boolean;
  onEdit: () => void;
  onOpenItem: (itemId: WorkItemId) => void;
}) {
  const gt = useGT();
  const label = gt({ context: "parent work item" })`Parent`;
  const summary = item.parentSummary;
  const parentId = item.parent;
  const url = summary?.url ?? null;
  const open =
    summary?.inSource && parentId
      ? () => onOpenItem(parentId)
      : url
        ? () => void tryOpenExternalUrl(url, "markdown-link")
        : undefined;

  // Without a parent there is no row: Add parent or blocker adds one.
  if (summary === undefined) {
    if (parentId === null) return null;
    return editable ? (
      <ListRow label={label} detail={parentId} onPress={onEdit} />
    ) : (
      <ListRowLayout label={label} detail={parentId} />
    );
  }

  const leading = (
    <WorkStatusMark
      status={{
        status: summary.status,
        ...(summary.statusName === undefined ? {} : { name: summary.statusName }),
      }}
      workflow={workflow}
      size={20}
    />
  );
  const description = `${summary.key} ${summary.title}`;
  if (editable) {
    return (
      <ListRow
        leading={leading}
        label={label}
        description={description}
        onPress={onEdit}
        meta={
          open ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={summary.inSource ? gt`Open in Work` : gt`Open link`}
              hitSlop={8}
              onPress={open}
            >
              <SymbolView name="arrow.up.right" size={18} tintColorClassName="text-foreground" />
            </Pressable>
          ) : undefined
        }
      />
    );
  }
  return open ? (
    <ListRow leading={leading} label={label} description={description} onPress={open} />
  ) : (
    <ListRowLayout leading={leading} label={label} description={description} />
  );
}
