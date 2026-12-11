/**
 * The closing words of every comment Work posts itself: a thread's result and its later pull
 * request (`threadResult.ts`), Factory's updates (`FactoryWorkComments.ts`) and an agent's signed
 * comment (`attribution.ts`). Work finds such a comment again by its text, so it is never edited or
 * deleted from Work. A tracker's rich text may escape `#` on the way back to Markdown.
 */
const WORK_POSTED = [
  /\bForedeck thread \S+, (?:result|pull request \\?#\d+)\./,
  /\bFactory delivery [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}, update \d+\./i,
  /\bposted by .+ via Foredeck\b/,
];

/** Whether Work posted the comment with this text. */
export const workPostedComment = (body: string): boolean =>
  WORK_POSTED.some((pattern) => pattern.test(body));

/** The comments, each marked when Work posted it. */
export const markWorkPostedComments = <C extends { readonly body: string }>(
  comments: ReadonlyArray<C>,
): ReadonlyArray<C & { readonly postedByWork?: boolean }> =>
  comments.map((comment) =>
    workPostedComment(comment.body) ? { ...comment, postedByWork: true } : comment,
  );
