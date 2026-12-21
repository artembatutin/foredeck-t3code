export interface WorkflowRunStepsRead {
  readonly hasSteps: boolean;
  readonly hasError: boolean;
  readonly isPending: boolean;
}

// A failed read stays on screen while it runs again, so the button shows that it is working.
export const workflowRunStepsRetry = ({ hasSteps, hasError, isPending }: WorkflowRunStepsRead) =>
  hasSteps || !hasError ? null : isPending ? "retrying" : "retry";
