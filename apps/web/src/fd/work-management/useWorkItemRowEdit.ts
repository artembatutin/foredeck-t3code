import { useAtomValue } from "@effect/atom-react";
import {
  workAssigneeSuggestions,
  workBoardColumnOf,
  workBoardColumns,
  workBoardWorkflow,
  type WorkBoardWorkflows,
  workWorkflowQuery,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkItemSummary,
  WorkSourceId,
  WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";
import { workSourceBoardColumns } from "@t3tools/contracts/fd/work-management";
import * as Atom from "effect/reactivity/Atom";
import { type RefObject, useRef } from "react";

import { useEnvironmentQuery } from "../../state/query";
import {
  useWorkReadable,
  useWorkSupport,
  useWorkWritable,
  workCommands,
  workEnvironment,
} from "./state";
import { workLabelCounts } from "./labelChoices";
import type { WorkItemRowEdit } from "./WorkItemListRow";
import { workMoveTargets } from "./WorkMoveMenu";
import { useWorkListStatusMoves, useWorkQuickEdits } from "./WorkQuickEdit";

const EMPTY_WORKFLOWS = Atom.make((): WorkBoardWorkflows => ({
  statuses: new Map(),
  priorities: new Map(),
  waiting: false,
}));

/**
 * Edits made from rows outside the Work page, such as Factory's: each shows at once and a failed
 * one is taken back with a toast, as on Work's own rows. One per screen, so its rows share it.
 */
export function useWorkRowQuickEdits({ onStale }: { onStale: () => void }) {
  const anchor: RefObject<HTMLElement | null> = useRef(null);
  return useWorkQuickEdits({ onStale, toastAnchor: anchor });
}

/**
 * What a row outside the Work page may change of one item, read as Work's own rows read it: the
 * item's source, this connection's grants, the source's priorities and statuses, and the menu's
 * Status from the source's workflow. `people` are the items whose assignees the picker suggests.
 */
export function useWorkItemRowEdit({
  environmentId,
  projectId,
  item,
  quickEdits,
  people,
  onStale,
  openItem,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  item: WorkItemSummary;
  quickEdits: ReturnType<typeof useWorkRowQuickEdits>;
  people: () => ReadonlyArray<Pick<WorkItemSummary, "ref" | "assignee" | "labels">>;
  onStale: () => void;
  /** Opens the item where a status move needs its panel to finish. */
  openItem: (item: WorkItemSummary) => void;
}): {
  readonly edit: WorkItemRowEdit;
  readonly workflow: ReadonlyArray<WorkWorkflowStatus> | null;
} {
  const sourceId: WorkSourceId = item.ref.sourceId;
  const readable = useWorkReadable(environmentId);
  const support = useWorkSupport();
  const sources = useEnvironmentQuery(
    readable
      ? workEnvironment.sources({ environmentId, input: { projectId, includeDisconnected: false } })
      : null,
  ).data;
  const source = sources?.sources.find((candidate) => candidate.sourceId === sourceId) ?? null;
  const supported = workWorkflowQuery(support.get(environmentId), sourceId) !== undefined;
  const workflows = useAtomValue(
    source === null
      ? EMPTY_WORKFLOWS
      : workEnvironment.workflows({ environmentId, sourceIds: [sourceId], supported }),
  );
  const canWrite = useWorkWritable(environmentId, workCommands.updateItem, "items.write");
  const canSetStatus = useWorkWritable(environmentId, workCommands.setStatus, "items.write");
  const toastAnchor = useRef<HTMLElement | null>(null);
  const statusMoves = useWorkListStatusMoves({ onStale, openItem, toastAnchor });
  const workflow = workflows.statuses.get(sourceId) ?? null;
  return {
    workflow,
    edit: {
      source,
      canWrite,
      priorities: workflows.priorities.get(sourceId) ?? null,
      update: quickEdits.update,
      suggestions: () => workAssigneeSuggestions(people(), sourceId),
      labels: () => workLabelCounts(people(), sourceId),
      status:
        source === null || !canSetStatus
          ? null
          : () => {
              const columns = workBoardColumns(
                [
                  {
                    sourceId,
                    statuses: workBoardWorkflow(source, workflow),
                    shown: workSourceBoardColumns(source.config),
                  },
                ],
                { workStatusColumns: !supported },
              );
              return {
                move: workMoveTargets(
                  columns,
                  sourceId,
                  workBoardColumnOf(columns, item),
                  null,
                  statusMoves.columnName,
                  workflow,
                ),
                loading: false,
                onMove: (key) => void statusMoves.move(environmentId, source, item, columns, key),
              };
            },
    },
  };
}
