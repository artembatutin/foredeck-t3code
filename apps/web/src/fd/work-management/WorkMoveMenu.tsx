import {
  type WorkBoardColumn,
  type WorkStatusMark as WorkStatusMarkKind,
  workBoardAccepts,
  workBoardReachable,
  workColumnStatus,
  workStatusMark,
} from "@t3tools/client-runtime/fd/work-management";
import type {
  WorkSourceId,
  WorkTransition,
  WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";
import { T } from "gt-react";
import { CheckIcon } from "lucide-react";

import {
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuSeparator,
} from "../../components/ui/menu";
import { WorkStatusMark } from "./shared";

export interface WorkMoveTarget {
  readonly key: string;
  readonly name: string;
  /** The mark the row shows, by the status's name and place in the item's source's workflow. */
  readonly mark: WorkStatusMarkKind;
}

/** What a status menu offers an item: where it is, where it can go, and which of those it reaches. */
export interface WorkMoveTargets {
  readonly current: WorkMoveTarget | null;
  /** The other columns the item's source has, in board order. */
  readonly targets: ReadonlyArray<WorkMoveTarget>;
  /** Keys of the targets its transitions reach, once they are known. */
  readonly reachable: ReadonlyArray<string> | null;
}

/** The rows of a status menu: those reachable from here, then the rest. */
export interface WorkMoveRows {
  readonly here: ReadonlyArray<string>;
  readonly rest: ReadonlyArray<string>;
  /** Whether the transitions are known, so the rest are marked not reachable. */
  readonly known: boolean;
}

/**
 * The statuses an item of `sourceId` sitting in `from` can move to among `columns`; `transitions`
 * are null for a source without them or before they are read. `workflow` is that source's own,
 * which marks each status as its list rows do.
 */
export const workMoveTargets = (
  columns: ReadonlyArray<WorkBoardColumn>,
  sourceId: WorkSourceId,
  from: WorkBoardColumn | null,
  transitions: ReadonlyArray<WorkTransition> | null,
  nameOf: (column: WorkBoardColumn) => string,
  workflow: ReadonlyArray<WorkWorkflowStatus> | null = null,
): WorkMoveTargets => {
  const target = (column: WorkBoardColumn): WorkMoveTarget => ({
    key: column.key,
    name: nameOf(column),
    mark: workStatusMark(workColumnStatus(column), workflow),
  });
  return {
    current: from === null ? null : target(from),
    targets: columns
      .filter((column) => column.key !== from?.key && workBoardAccepts(column, sourceId))
      .map(target),
    reachable:
      transitions === null
        ? null
        : workBoardReachable(columns, sourceId, transitions, from).map((column) => column.key),
  };
};

export const workMoveRows = ({ targets, reachable }: WorkMoveTargets): WorkMoveRows => ({
  known: reachable !== null,
  here: targets.filter((target) => reachable?.includes(target.key) === true).map((t) => t.key),
  rest: targets.filter((target) => reachable?.includes(target.key) !== true).map((t) => t.key),
});

/**
 * A status menu's rows, as a board card's Move to and the item panel's status menu both draw them:
 * the current status marked, then From here and Other statuses. `rows` may hold keys of an earlier
 * read; any target they miss goes last.
 */
export function WorkMoveMenuItems({
  current,
  targets,
  rows,
  loading,
  onMove,
}: {
  current: WorkMoveTarget | null;
  targets: ReadonlyArray<WorkMoveTarget>;
  rows: WorkMoveRows;
  loading: boolean;
  onMove: (key: string) => void;
}) {
  if (loading) {
    return (
      <MenuItem disabled>
        <T context="shown in a menu while the statuses a work item can move to load">
          Loading statuses…
        </T>
      </MenuItem>
    );
  }
  const targetOf = (key: string) => targets.filter((target) => target.key === key);
  const here = rows.here.flatMap(targetOf);
  const rest = [
    ...rows.rest.flatMap(targetOf),
    ...targets.filter(
      (target) => !rows.here.includes(target.key) && !rows.rest.includes(target.key),
    ),
  ];
  const menuItem = (target: WorkMoveTarget, unreachable = false) => (
    <MenuItem key={target.key} onClick={() => onMove(target.key)}>
      <WorkStatusMark mark={target.mark} />
      {target.name}
      {unreachable ? (
        <MenuItemDetail data-unreachable>
          <T context="beside a status a work item cannot move to from its current status">
            Not reachable from here
          </T>
        </MenuItemDetail>
      ) : null}
    </MenuItem>
  );
  return (
    <>
      {current === null ? null : (
        <>
          <MenuItem data-current aria-current="true">
            <WorkStatusMark mark={current.mark} />
            {current.name}
            <CheckIcon className="ms-auto" />
          </MenuItem>
          {here.length + rest.length === 0 ? null : <MenuSeparator />}
        </>
      )}
      {here.length === 0 ? null : (
        <>
          <MenuGroup>
            <MenuGroupLabel>
              <T context="statuses a work item can move to from its current status">From here</T>
            </MenuGroupLabel>
            {here.map((target) => menuItem(target))}
          </MenuGroup>
          {rest.length === 0 ? null : <MenuSeparator />}
        </>
      )}
      {rest.length === 0 ? null : (
        <MenuGroup>
          <MenuGroupLabel>
            {here.length === 0 ? <T>Move to</T> : <T>Other statuses</T>}
          </MenuGroupLabel>
          {rest.map((target) => menuItem(target, rows.known))}
        </MenuGroup>
      )}
    </>
  );
}
