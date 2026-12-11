import type { WorkComment } from "@t3tools/contracts/fd/work-management";

import { workCommentDisplayText } from "./model.ts";

const QUOTE_LINES = 3;
const QUOTE_LINE_CHARS = 200;

/**
 * A reply's quote of `comment`: `header`, such as "Ann wrote:", then the comment's first lines,
 * each as a Markdown quote line, and a blank line to write under. Trackers have no threads, so a
 * reply is an ordinary comment that quotes the one it answers.
 */
export const workReplyQuote = (comment: Pick<WorkComment, "body">, header: string): string => {
  const lines = workCommentDisplayText(comment.body)
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0 && !/^\s*>/.test(line));
  const shown = lines
    .slice(0, QUOTE_LINES)
    .map((line) => (line.length > QUOTE_LINE_CHARS ? `${line.slice(0, QUOTE_LINE_CHARS)}…` : line));
  if (lines.length > QUOTE_LINES) shown.push("…");
  return [header, ...shown].map((line) => `> ${line}`).join("\n") + "\n\n";
};

const PREVIEW_CHARS = 80;

/** A comment's first line of its own, past any quote it opens with, cut to about 80 characters. */
export const workCommentPreview = (body: string): string => {
  const lines = workCommentDisplayText(body)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const line = lines.find((each) => !each.startsWith(">")) ?? lines[0] ?? "";
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS).trimEnd()}…` : line;
};

/** The comment box after a reply: what was typed stays, and the quote follows it. */
export const workReplyDraft = (typed: string, quote: string): string =>
  typed.trim().length === 0 ? quote : `${typed.trimEnd()}\n\n${quote}`;

/** What a comment offers beside Reply. `edit` is `source` where only the tracker can show it whole. */
export interface WorkCommentActions {
  readonly edit: "here" | "source" | null;
  readonly delete: boolean;
}

/**
 * A comment the source's account wrote can be edited and deleted where the source allows, unless
 * Work posted it: Work finds those again by their text.
 */
export const workCommentActions = (
  comment: Pick<WorkComment, "mine" | "postedByWork" | "partial">,
  input: { readonly commentEdits: boolean; readonly writable: boolean },
): WorkCommentActions => {
  if (!input.commentEdits || !input.writable || comment.mine !== true) {
    return { edit: null, delete: false };
  }
  if (comment.postedByWork === true) return { edit: null, delete: false };
  return { edit: comment.partial === true ? "source" : "here", delete: true };
};

/**
 * The comments to show: the older pages loaded, oldest first, then the item's own. A comment in
 * both, as when one was posted between reads, shows once, as the item has it now.
 */
export const workCommentsShown = <C extends { readonly id: string }>(
  older: ReadonlyArray<C>,
  current: ReadonlyArray<C>,
): ReadonlyArray<C> => {
  const known = new Set(current.map((comment) => comment.id));
  const seen = new Set<string>();
  const kept = older.filter((comment) => {
    if (known.has(comment.id) || seen.has(comment.id)) return false;
    seen.add(comment.id);
    return true;
  });
  return kept.length === 0 ? current : [...kept, ...current];
};
