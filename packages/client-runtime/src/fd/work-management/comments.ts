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

/** Text compared across a tracker's round trip: Markdown escapes and line breaks may differ. */
const comparable = (text: string): string =>
  text
    .replace(/\\([\\`*_~[\]<>()#+\-.!|{}])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

const quoteContent = (lines: ReadonlyArray<string>): string =>
  comparable(lines.map((line) => line.replace(/^\s*>\s?/, "")).join(" "));

/** A reply's leading quote, and the words written under it. */
export interface WorkReplyQuoted<C> {
  /** The comment quoted, when it is one of those shown before the reply. */
  readonly quoted: C | undefined;
  /** The quote's header and first line, which a quote of no shown comment folds to. */
  readonly opening: string;
  readonly quote: string;
  readonly rest: string;
}

/** A quote's header line as Reply writes it in every language: a name and a closing colon. */
const REPLY_HEADER = /^\S.*[:：]$/;

/**
 * The quote `body` opens with, as Reply writes it: a header such as "Ann wrote:", then quoted
 * lines. The latest of `earlier` whose author and first lines it quotes is `quoted`; a quote
 * edited in the box, or of a comment not loaded, still counts when its own lines open with that
 * header. Any other leading quote is left as an ordinary quote.
 */
export const workReplyQuoted = <C extends Pick<WorkComment, "body" | "author">>(
  body: string,
  earlier: ReadonlyArray<C>,
): WorkReplyQuoted<C> | undefined => {
  const lines = workCommentDisplayText(body).split(/\r?\n/);
  const end = lines.findIndex((line) => !/^\s*>/.test(line));
  const quoteLines = end === -1 ? lines : lines.slice(0, end);
  if (quoteLines.length === 0) return undefined;
  const [header = "", ...quotedLines] = quoteLines.map((line) =>
    comparable(line.replace(/^\s*>\s?/, "")),
  );
  const first = quotedLines.find((line) => line.length > 0);
  const reply = (quoted: C | undefined): WorkReplyQuoted<C> => ({
    quoted,
    opening: first === undefined ? header : `${header} ${first}`,
    quote: quoteLines.join("\n"),
    rest: (end === -1 ? [] : lines.slice(end)).join("\n").trim(),
  });
  const quoted = quoteContent(quoteLines);
  for (const comment of [...earlier].reverse()) {
    const expected = quoteContent(workReplyQuote(comment, "").split("\n").slice(1));
    if (expected.length === 0 || !quoted.endsWith(expected)) continue;
    const named = quoted.slice(0, quoted.length - expected.length).trim();
    const author = comment.author === null ? "" : comparable(comment.author.label);
    if (named.length === 0 || !named.includes(author)) continue;
    return reply(comment);
  }
  if (!REPLY_HEADER.test(header) || first === undefined) return undefined;
  return reply(undefined);
};

/** The earlier comment this one opens by addressing, `@Ann …`, as a tracker's own Reply writes it. */
const addressed = <C extends Pick<WorkComment, "id" | "body" | "author">>(
  comment: C,
  earlier: ReadonlyArray<C>,
): C | undefined => {
  const opening = comparable(workCommentDisplayText(comment.body));
  if (!opening.startsWith("@")) return undefined;
  return earlier.findLast(({ author }) => {
    if (author === null || author.id === comment.author?.id) return false;
    const mention = `@${comparable(author.label)}`;
    return opening.startsWith(mention) && !/^[\p{L}\p{N}]/u.test(opening.slice(mention.length));
  });
};

export interface WorkCommentThread<C> {
  readonly root: C;
  /** Every reply under it, replies to replies included, in the order they were written. */
  readonly replies: ReadonlyArray<C>;
}

/**
 * The comments with each reply under the comment its conversation starts at. Trackers hold no reply
 * links, so a reply is one that quotes an earlier comment or opens by mentioning its author.
 */
export const workCommentThreads = <C extends Pick<WorkComment, "id" | "body" | "author">>(
  comments: ReadonlyArray<C>,
): ReadonlyArray<WorkCommentThread<C>> => {
  const threads: Array<{ readonly root: C; readonly replies: Array<C> }> = [];
  const threadOf = new Map<string, (typeof threads)[number]>();
  comments.forEach((comment, index) => {
    const earlier = comments.slice(0, index);
    const quote = workReplyQuoted(comment.body, earlier);
    const answered = quote === undefined ? addressed(comment, earlier) : quote.quoted;
    const thread = answered === undefined ? undefined : threadOf.get(answered.id);
    if (thread !== undefined) {
      thread.replies.push(comment);
      threadOf.set(comment.id, thread);
      return;
    }
    const started = { root: comment, replies: [] };
    threads.push(started);
    threadOf.set(comment.id, started);
  });
  return threads;
};

/** The comment a reply sends: its quote, once, then what was typed under it. */
export const workReplyBody = (quote: string, typed: string): string =>
  `${quote.trimEnd()}\n\n${typed.trimStart()}`;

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
