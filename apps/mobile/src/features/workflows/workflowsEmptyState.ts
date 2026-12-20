export interface WorkflowsEnvironmentLoad {
  readonly loaded: boolean;
  readonly failed: boolean;
  readonly hasRuns: boolean;
}

// An environment whose runs failed to load was never read, so it cannot vouch for "no runs".
export const showsWorkflowsEmptyState = (environments: ReadonlyArray<WorkflowsEnvironmentLoad>) =>
  environments.every(({ loaded, failed, hasRuns }) => loaded && !failed && !hasRuns);
