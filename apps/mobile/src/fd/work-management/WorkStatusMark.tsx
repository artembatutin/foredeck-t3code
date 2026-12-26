import { useAtomValue } from "@effect/atom-react";
import {
  type WorkBoardWorkflows,
  type WorkShownStatus,
  type WorkStatusFamily,
  workStatusMark,
  workStatusMarkParts,
  workStatusMarkShapes,
  workWorkflowQuery,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkSourceId,
  WorkStatus,
  WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";
import * as Atom from "effect/reactivity/Atom";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

import { useWorkSupport, workEnvironment } from "./state";

const ThemedSvg = withUniwind(Svg);

// Each family's colour, the same hues web's mark tokens use in light and dark.
const TINTS: Record<WorkStatusFamily, string> = {
  draft: "accent-icon-muted",
  todo: "accent-adaptive-zinc-500-400",
  progress: "accent-adaptive-amber-700-400",
  review: "accent-adaptive-violet-600-400",
  testing: "accent-adaptive-violet-600-400",
  blocked: "accent-adaptive-red-700-300",
  done: "accent-adaptive-emerald-600-400",
  cancelled: "accent-icon-muted",
  unknown: "accent-icon-muted",
};

/**
 * A status's mark as web draws it: by its tracker's name and its place in its source's
 * `workflow`. It sits beside the status's name or in a row that says it, so it is not announced.
 */
export function WorkStatusMark({
  status,
  workflow,
  size,
}: {
  readonly status: WorkStatus | WorkShownStatus;
  readonly workflow?: ReadonlyArray<WorkWorkflowStatus> | null | undefined;
  readonly size: number;
}) {
  const mark = workStatusMark(status, workflow);
  return (
    <ThemedSvg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      colorClassName={TINTS[workStatusMarkParts(mark).family]}
      accessible={false}
      testID={`status-mark-${mark}`}
    >
      {workStatusMarkShapes(mark).map((shape) =>
        shape.stroke ? (
          <Path
            key={shape.d}
            d={shape.d}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <Path key={shape.d} d={shape.d} fill="currentColor" fillRule="evenodd" />
        ),
      )}
    </ThemedSvg>
  );
}

const NO_WORKFLOWS = Atom.make((): WorkBoardWorkflows => ({
  statuses: new Map(),
  priorities: new Map(),
  waiting: false,
}));

/** Each source's own statuses, which choose its status marks; empty where none can be read. */
export function useWorkStatusWorkflows(
  environmentId: EnvironmentId | null,
  sourceIds: ReadonlyArray<WorkSourceId>,
): ReadonlyMap<WorkSourceId, ReadonlyArray<WorkWorkflowStatus> | null> {
  const support = useWorkSupport();
  const supported =
    environmentId !== null &&
    sourceIds[0] !== undefined &&
    workWorkflowQuery(support.get(environmentId), sourceIds[0]) !== undefined;
  return useAtomValue(
    environmentId === null || sourceIds.length === 0
      ? NO_WORKFLOWS
      : workEnvironment.workflows({ environmentId, sourceIds, supported }),
  ).statuses;
}
