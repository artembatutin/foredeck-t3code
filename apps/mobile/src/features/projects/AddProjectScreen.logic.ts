import { newTaskFlowKey } from "../threads/new-task-flow-state";
import { isDraftThreadRoute, type NewTaskDraftRouteParams } from "../threads/thread-route-state";

interface StackRoute {
  readonly key: string;
  readonly name: string;
  readonly params?: object;
}

const firstParam = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

/**
 * The draft whose project chooser opened Add project, so the added project is picked for it as
 * choosing one in the chooser is. Null when Add project opened from anywhere else.
 */
export function chooserDraftKey(
  routes: ReadonlyArray<StackRoute>,
  readFlowDraftKey: (flowKey: string) => string | null,
): string | null {
  const chooserIndex = routes.findLastIndex((route) => !route.name.startsWith("AddProject"));
  const chooser = routes[chooserIndex];
  if (chooser?.name !== "NewTaskProject") return null;
  const savedDraftId = firstParam((chooser.params as { draftId?: string | string[] })?.draftId);
  if (savedDraftId !== undefined) return savedDraftId;
  const draftRoute = routes[chooserIndex - 1];
  if (draftRoute === undefined || !isDraftThreadRoute(draftRoute)) return null;
  const flowKey = newTaskFlowKey(draftRoute);
  const draft = (draftRoute.params as { draft: NewTaskDraftRouteParams }).draft;
  return (flowKey && readFlowDraftKey(flowKey)) ?? firstParam(draft.draftId) ?? null;
}

/**
 * Rows that create a project are offered only on a connected environment that may add projects.
 * The reason shows only once the host has refused, not while its answer is unknown.
 */
export function addProjectCreateRowState(input: {
  readonly connected: boolean;
  readonly mayCreate: boolean;
  readonly refused: boolean;
  readonly subtitle: string;
  readonly cannotAddSubtitle: string;
}): { readonly enabled: boolean; readonly subtitle: string } {
  return {
    enabled: input.connected && input.mayCreate,
    subtitle: input.refused ? input.cannotAddSubtitle : input.subtitle,
  };
}

/**
 * Clone needs both source control write and project creation on a connected environment.
 * The reason shows only once the host has refused either scope, not while its answer is unknown.
 * A source that is not ready says it is being checked until the provider discovery first answers.
 */
export function addProjectCloneRowState(input: {
  readonly connected: boolean;
  readonly mayWriteSourceControl: boolean;
  readonly mayCreate: boolean;
  readonly sourceControlRefused: boolean;
  readonly createRefused: boolean;
  readonly sourceReady: boolean;
  readonly checking: boolean;
  readonly subtitle: string;
  readonly checkingSubtitle: string;
  readonly cannotCloneSubtitle: string;
}): { readonly ready: boolean; readonly subtitle: string } {
  return {
    ready: input.connected && input.mayWriteSourceControl && input.mayCreate && input.sourceReady,
    subtitle:
      input.sourceControlRefused || input.createRefused
        ? input.cannotCloneSubtitle
        : input.checking && !input.sourceReady
          ? input.checkingSubtitle
          : input.subtitle,
  };
}
