export interface WorkflowRunStepsRead {
  readonly hasSteps: boolean;
  readonly hasError: boolean;
  readonly isPending: boolean;
}

// A failed read stays on screen while it runs again, so the button shows that it is working.
export const workflowRunStepsRetry = ({ hasSteps, hasError, isPending }: WorkflowRunStepsRead) =>
  hasSteps || !hasError ? null : isPending ? "retrying" : "retry";

// A retired run already says why it cannot resume, whatever the connection may do.
export const showsResumeDenied = ({
  canOperate,
  retired,
}: {
  readonly canOperate: boolean;
  readonly retired: boolean;
}) => !canOperate && !retired;
