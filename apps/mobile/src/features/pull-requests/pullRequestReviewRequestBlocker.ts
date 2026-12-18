export type ReviewRequestBlocker = "reconnect" | "device" | "not-open" | "provider" | "repository";

// The first thing in the way, so the notice says what would actually fix it.
export function reviewRequestBlocker(input: {
  readonly pr:
    | {
        readonly state: string;
        readonly capabilities: { readonly reviewers: { readonly request: boolean } };
        readonly viewerPermissions: { readonly requestReviewers: boolean };
      }
    | null
    | undefined;
  readonly connected: boolean;
  readonly canWrite: boolean;
}): ReviewRequestBlocker | null {
  const { pr, connected, canWrite } = input;
  if (!pr) return null;
  if (!connected) return "reconnect";
  if (!canWrite) return "device";
  if (pr.state !== "open") return "not-open";
  if (!pr.capabilities.reviewers.request) return "provider";
  if (!pr.viewerPermissions.requestReviewers) return "repository";
  return null;
}
