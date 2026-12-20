export type DiscussionBodyState = "discussion" | "loading" | "failed" | "gone";

/** A failed read proves nothing about the discussion, so it is never reported as gone. */
export function discussionBodyState(input: {
  readonly pending: boolean;
  readonly error: string | null;
  readonly hasThread: boolean;
}): DiscussionBodyState {
  if (input.hasThread) return "discussion";
  if (input.pending) return "loading";
  return input.error ? "failed" : "gone";
}
