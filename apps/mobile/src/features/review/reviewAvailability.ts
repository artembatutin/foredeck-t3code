export function resolveReviewAvailability(input: {
  readonly hasEnvironmentPresentation: boolean;
  readonly isEnvironmentConnected: boolean;
  readonly hasCachedSelectedDiff: boolean;
  readonly hasAnyCachedDiff: boolean;
}): {
  readonly showConnectionNotice: boolean;
  readonly showSectionToolbar: boolean;
} {
  const showConnectionNotice =
    input.hasEnvironmentPresentation &&
    !input.isEnvironmentConnected &&
    !input.hasCachedSelectedDiff;

  return {
    showConnectionNotice,
    showSectionToolbar: !showConnectionNotice || input.hasAnyCachedDiff,
  };
}

export function reviewRetryState(input: {
  readonly hasError: boolean;
  readonly hasSelectedSection: boolean;
  readonly hasSelectedDiff: boolean;
  readonly isPending: boolean;
}): "retry" | "retrying" | null {
  if (!input.hasError || !input.hasSelectedSection || input.hasSelectedDiff) return null;
  return input.isPending ? "retrying" : "retry";
}
