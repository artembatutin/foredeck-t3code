/** What a device source row's problem line reads, and the detail its Details link opens. */
export function sourceProblemLine(
  status: {
    readonly tone: "pending" | "warning" | "error";
    readonly label: string;
    readonly detail?: string | undefined;
  },
  several: boolean,
): { readonly text: string; readonly details: string | undefined } {
  if (!status.detail || status.tone === "pending")
    return { text: status.label, details: undefined };
  if (status.tone === "error" && !several) return { text: status.detail, details: undefined };
  return { text: status.label, details: status.detail };
}
