interface UsageEnvironmentReport {
  readonly label: string;
  readonly canReadDiagnostics: boolean;
  readonly error: string | null;
  readonly summary: unknown;
}

/**
 * What the Cost tab says about selected environments that could not report, and whether totals
 * still show. Null when none may read diagnostics: the screen's no-permission state covers that.
 */
export function usageEnvironmentErrors(selected: readonly UsageEnvironmentReport[]): {
  readonly lines: readonly string[];
  readonly showDashboard: boolean;
} | null {
  if (!selected.some(({ canReadDiagnostics }) => canReadDiagnostics)) return null;
  const lines = selected.flatMap(({ label, error }) =>
    error === null ? [] : [selected.length > 1 ? `${label}: ${error}` : error],
  );
  return {
    lines,
    showDashboard: lines.length === 0 || selected.some(({ summary }) => summary !== null),
  };
}
