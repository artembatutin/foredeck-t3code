import {
  workCommentActions,
  workCommentPreview,
  workCommentDisplayText,
  workCommentRuns,
  workCommentsShown,
  type WorkCommentThread,
  workCommentThreads,
  workMentionsIn,
  workReplyBody,
  workReplyQuote,
  workReplyQuoted,
  type WorkReplyQuoted,
  type WorkWriteOutcome,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkComment,
  WorkItemDetail as WorkItemDetailValue,
  WorkPerson,
} from "@t3tools/contracts/fd/work-management";
import { PencilIcon, ReplyIcon, Trash2Icon, XIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { cn, isMacPlatform, randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { FdCard, FdExternalLinkIcon, FdFold, FdIconAction, FdRelativeTime } from "../list-rows";
import { EMPTY_DRAFT, useWorkCommentDraft } from "./commentDraft";
import { SOURCE_KIND_LABELS } from "./shared";
import { useWorkWritable, workCommands } from "./state";
import { WorkMarkdown } from "./WorkMarkdown";
import { WorkMentionTextarea } from "./WorkMentionTextarea";
import { WorkPanelSection } from "./WorkPanelSection";

/** The nearest ancestor that scrolls, which the panel's content does. */
const scrollParent = (element: HTMLElement): HTMLElement | null => {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight) return node;
  }
  return null;
};

/** The row drawn for comment `id` in `list`. */
const rowIn = (list: HTMLElement | null, id: string) =>
  [...(list?.querySelectorAll<HTMLElement>("[data-comment-id]") ?? [])].find(
    (element) => element.dataset.commentId === id,
  );

/** The item panel's comments: older pages on request, Reply, and Edit and Delete of one's own. */
export function WorkCommentsSection({
  environmentId,
  item,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: WorkItemDetailValue;
}) {
  const gt = useGT();
  const comment = useAtomCommand(workCommands.comment);
  const commentsPage = useAtomCommand(workCommands.commentsPage);
  const editComment = useAtomCommand(workCommands.editComment);
  const deleteComment = useAtomCommand(workCommands.deleteComment);
  const canComment = useWorkWritable(environmentId, workCommands.comment, "comments");
  const canChange = useWorkWritable(environmentId, workCommands.editComment, "comments");
  const saved = useWorkCommentDraft(environmentId, item.ref);
  const draft = saved.draft.body;
  const draftMentions = saved.draft.mentions;
  const [focused, setFocused] = useState(false);
  // The page keys the panel by item, so older pages never carry over to another item.
  const [older, setOlder] = useState<{
    readonly comments: ReadonlyArray<WorkComment>;
    readonly cursor: string | undefined;
  } | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [editing, setEditing] = useState<{
    readonly id: string;
    readonly value: string;
    readonly mentions: ReadonlyArray<WorkPerson>;
  } | null>(null);
  const [deleting, setDeleting] = useState<WorkComment | null>(null);
  const [openQuotes, setOpenQuotes] = useState<ReadonlySet<string>>(() => new Set());
  const [pending, setPending] = useState(false);
  /** Comments posted and not yet read back; `id` is the source's once the write answers. */
  const [sending, setSending] = useState<
    ReadonlyArray<{
      readonly key: string;
      readonly body: string;
      readonly mentions: ReadonlyArray<WorkPerson>;
      readonly id?: string;
    }>
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);
  /** The comment that was oldest before a page went in above it, and where it was on screen. */
  const keepPlace = useRef<{ readonly id: string; readonly top: number } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the panel once a loaded page is in the DOM, so the comment read stays put.
  useLayoutEffect(() => {
    const kept = keepPlace.current;
    keepPlace.current = null;
    if (kept === null) return;
    // Found again: a reply the page's comment now heads is drawn anew inside that thread.
    const anchor = rowIn(listRef.current, kept.id);
    const scroller = anchor === undefined ? null : scrollParent(anchor);
    if (anchor !== undefined && scroller !== null) {
      scroller.scrollTop += anchor.getBoundingClientRect().top - kept.top;
    }
  });

  const mac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
  const commentBox = canComment && item.invalid === null && item.capabilities.comments === "add";
  const commentEdits = item.capabilities.commentEdits === true && item.invalid === null;
  const shown = workCommentsShown(older?.comments ?? [], item.comments);
  const cursor = older === null ? item.commentsCursor : older.cursor;
  const olderLeft = older === null ? item.commentsTruncated : older.cursor !== undefined;
  const sourceName = SOURCE_KIND_LABELS[item.kind];
  const shownIds = new Set(shown.map((entry) => entry.id));
  const unsent = sending.filter((entry) => entry.id === undefined || !shownIds.has(entry.id));
  const notified = workMentionsIn(draft, draftMentions);
  const authorOf = (entry: WorkComment) =>
    entry.author?.label ?? gt({ context: "unknown comment author" })`Unknown`;
  const stored = saved.draft.replyTo;
  const windowStart = item.comments[0]?.createdAt;
  // The comment as shown now. One missing from the comments read was deleted, unless it is older
  // than all of them and so may sit on a page not loaded.
  const replyTo =
    stored === undefined
      ? undefined
      : (shown.find((entry) => entry.id === stored.id) ??
        (olderLeft &&
        (windowStart === undefined || Date.parse(stored.createdAt) <= Date.parse(windowStart))
          ? stored
          : undefined));
  const replies = new Map(
    shown.map((entry, index) => [entry.id, workReplyQuoted(entry.body, shown.slice(0, index))]),
  );

  const run = async <A,>(write: () => Promise<WorkWriteOutcome<A>>, showError = setError) => {
    setPending(true);
    const outcome = await write();
    setPending(false);
    showError(outcome._tag === "failed" ? outcome.message : null);
    return outcome;
  };

  /** Shows the comment at once and empties the box; a failed write puts the text back. */
  const addComment = async () => {
    if (draft.trim().length === 0) return;
    const typed = draft;
    const answered = replyTo;
    const body =
      answered === undefined
        ? typed
        : workReplyBody(
            workReplyQuote(answered, gt`${{ author: authorOf(answered) }} wrote:`),
            typed,
          );
    const mentions = workMentionsIn(typed, draftMentions);
    const key = randomUUID();
    setSending((current) => [...current, { key, body, mentions }]);
    saved.update(() => EMPTY_DRAFT);
    const outcome = await run(async () =>
      workWriteOutcome(
        await comment({
          environmentId,
          input: {
            ref: item.ref,
            body,
            clientRequestId: key,
            ...(mentions.length === 0 ? {} : { mentions }),
          },
        }),
      ),
    );
    const id = outcome._tag === "success" ? outcome.value.commentId : null;
    // Kept under its id until the item's comments read it back, so it never blinks out.
    setSending((current) =>
      id === null
        ? current.filter((entry) => entry.key !== key)
        : current.map((entry) => (entry.key === key ? { ...entry, id } : entry)),
    );
    if (outcome._tag === "success") return;
    saved.update((current) => {
      const restored = current.replyTo ?? answered;
      return {
        body: current.body.length === 0 ? typed : `${typed}\n\n${current.body}`,
        mentions: [...mentions, ...current.mentions],
        ...(restored === undefined ? {} : { replyTo: restored }),
      };
    });
  };

  const commentRow = (id: string) => rowIn(listRef.current, id);

  /** Makes the comment the one the draft answers, leaving the text alone, and focuses the box. */
  const reply = (entry: WorkComment) => {
    flushSync(() => {
      saved.update((current) => ({ ...current, replyTo: entry }));
      setFocused(true);
    });
    boxRef.current?.querySelector("textarea")?.focus({ preventScroll: true });
  };

  const dismissReply = () => saved.update(({ replyTo: _replyTo, ...current }) => current);

  /** Loads the page before the oldest comment shown, keeping that comment where it was on screen. */
  const loadOlder = async () => {
    if (cursor === undefined || loadingRef.current) return;
    loadingRef.current = true;
    setLoadingOlder(true);
    const outcome = workWriteOutcome(
      await commentsPage({ environmentId, input: { ref: item.ref, cursor } }),
    );
    loadingRef.current = false;
    if (outcome._tag !== "success") {
      setLoadingOlder(false);
      setError(outcome._tag === "failed" ? outcome.message : null);
      return;
    }
    const anchorId = shown[0]?.id;
    const anchor = anchorId === undefined ? null : (commentRow(anchorId) ?? null);
    keepPlace.current =
      anchor === null || anchorId === undefined
        ? null
        : { id: anchorId, top: anchor.getBoundingClientRect().top };
    setLoadingOlder(false);
    setError(null);
    // Everything shown now is kept with the page: the item's comments are a window of its latest,
    // so one a newer comment pushes out of that window must not drop from the panel.
    setOlder({
      comments: [...outcome.value.comments, ...shown],
      cursor: outcome.value.cursor,
    });
  };

  /** Applies a change to a comment of the older pages too, which no refresh reads again. */
  const changeOlder = (
    change: (comments: ReadonlyArray<WorkComment>) => ReadonlyArray<WorkComment>,
  ) =>
    setOlder((current) =>
      current === null ? null : { ...current, comments: change(current.comments) },
    );

  const saveEdit = async () => {
    if (editing === null || editing.value.trim().length === 0) return;
    const { id, value } = editing;
    const mentions = workMentionsIn(value, editing.mentions);
    const outcome = await run(async () =>
      workWriteOutcome(
        await editComment({
          environmentId,
          input: {
            ref: item.ref,
            commentId: id,
            body: value,
            ...(mentions.length === 0 ? {} : { mentions }),
          },
        }),
      ),
    );
    if (outcome._tag !== "success") return;
    setEditing(null);
    changeOlder((comments) =>
      comments.map((each) =>
        each.id === id ? { ...each, body: value, edited: true, mentions } : each,
      ),
    );
  };

  /** Cmd+Enter (Ctrl+Enter off Mac) sends; Escape runs `cancel` when there is one. */
  const shortcuts =
    (send: () => void, cancel?: () => void) => (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Enter" && (mac ? event.metaKey : event.ctrlKey)) {
        event.preventDefault();
        if (!pending) send();
        return;
      }
      if (event.key === "Escape" && cancel !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    };

  const confirmDelete = async () => {
    if (deleting === null) return;
    const { id } = deleting;
    const outcome = await run(
      async () =>
        workWriteOutcome(
          await deleteComment({ environmentId, input: { ref: item.ref, commentId: id } }),
        ),
      setDeleteError,
    );
    if (outcome._tag !== "success") return;
    setDeleting(null);
    if (saved.draft.replyTo?.id === id) dismissReply();
    changeOlder((comments) => comments.filter((each) => each.id !== id));
  };

  /** Opens or closes a reply's quote; opening it brings the comment it quotes into view. */
  const toggleQuote = (key: string, quotedId: string | undefined) => {
    const opening = !openQuotes.has(key);
    setOpenQuotes((current) => {
      const next = new Set(current);
      if (opening) next.add(key);
      else next.delete(key);
      return next;
    });
    if (!opening || quotedId === undefined) return;
    commentRow(quotedId)?.scrollIntoView({ block: "nearest" });
  };

  /**
   * A comment's text; a reply's quote folds to one line, and a reply set in under the comment it
   * quotes drops the quote, since its place says what it answers.
   */
  const renderBody = (
    key: string,
    body: string,
    mentions: WorkComment["mentions"],
    replied: WorkReplyQuoted<WorkComment> | undefined,
    under?: WorkComment,
  ) => {
    const markdown = (text: string, people = mentions) => (
      <WorkMarkdown text={text} environmentId={environmentId} mentions={people} fold />
    );
    if (replied === undefined) return markdown(workCommentDisplayText(body));
    if (under !== undefined && replied.quoted === under && replied.rest.length > 0) {
      return markdown(replied.rest);
    }
    const open = openQuotes.has(key);
    const { quoted } = replied;
    const author = quoted?.author?.label ?? gt({ context: "unknown comment author" })`Unknown`;
    const line =
      quoted === undefined
        ? replied.opening
        : `${author}: ${workReplyQuote(quoted, "").split("\n")[1]?.replace(/^> /, "") ?? ""}`;
    // Opened, the quote's own header names the author, so it stands in for the folded line.
    const [header = "", ...quotedLines] = replied.quote.split("\n");
    return (
      <>
        <button
          type="button"
          aria-expanded={open}
          className="block w-full cursor-pointer truncate text-left text-muted-foreground text-xs hover:text-foreground"
          onClick={() => toggleQuote(key, quoted?.id)}
        >
          {open ? header.replace(/^\s*>\s?/, "") : line}
        </button>
        {open ? markdown(quotedLines.join("\n"), quoted?.mentions ?? mentions) : null}
        {replied.rest.length === 0 ? null : markdown(replied.rest)}
      </>
    );
  };

  /** `under` is the comment that heads the thread a reply is set in under. */
  const renderComment = (entry: WorkComment, under?: WorkComment) => {
    const actions = workCommentActions(entry, { commentEdits, writable: canChange });
    const editingThis = editing?.id === entry.id;
    return (
      <div
        key={entry.id}
        data-comment-id={entry.id}
        data-replying={replyTo?.id === entry.id ? true : undefined}
        className={cn(
          "space-y-1",
          replyTo?.id === entry.id && "-mx-1 rounded-sm bg-accent/60 px-1",
        )}
      >
        <div className="flex min-w-0 items-center gap-1">
          <p className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
            <span className="font-medium text-foreground">{authorOf(entry)}</span> ·{" "}
            <FdRelativeTime at={entry.createdAt} />
            {entry.edited === true ? (
              <>
                {" · "}
                {gt({ context: "a comment changed after it was posted" })`edited`}
              </>
            ) : null}
          </p>
          {commentBox && !editingThis ? (
            <FdIconAction
              label={gt({ context: "verb, quotes the comment in a new one" })`Reply`}
              onClick={() => reply(entry)}
            >
              <ReplyIcon />
            </FdIconAction>
          ) : null}
          {actions.edit === "here" && !editingThis ? (
            <FdIconAction
              label={gt({ context: "verb, changes the comment" })`Edit`}
              onClick={() =>
                setEditing({ id: entry.id, value: entry.body, mentions: entry.mentions ?? [] })
              }
            >
              <PencilIcon />
            </FdIconAction>
          ) : null}
          {actions.edit === "source" && item.url !== null ? (
            <FdIconAction
              label={gt`Edit in ${{ source: sourceName }}`}
              render={<a href={item.url} target="_blank" rel="noreferrer" />}
            >
              <FdExternalLinkIcon />
            </FdIconAction>
          ) : null}
          {actions.delete ? (
            <FdIconAction
              variant="ghost-destructive"
              label={gt`Delete comment`}
              onClick={() => {
                setDeleteError(null);
                setDeleting(entry);
              }}
            >
              <Trash2Icon />
            </FdIconAction>
          ) : null}
        </div>
        {editingThis ? (
          <div className="space-y-2">
            <WorkMentionTextarea
              environmentId={environmentId}
              item={item}
              aria-label={gt`Edit comment`}
              value={editing.value}
              onValueChange={(value) => setEditing({ ...editing, value })}
              onKeyDown={shortcuts(
                () => void saveEdit(),
                () => setEditing(null),
              )}
              onMention={(person) =>
                setEditing((current) =>
                  current === null ? null : { ...current, mentions: [...current.mentions, person] },
                )
              }
            />
            <div className="flex gap-2">
              <Button
                size="xs"
                disabled={pending || editing.value.trim().length === 0}
                onClick={() => void saveEdit()}
              >
                <T context="verb, saves the comment">Save</T>
              </Button>
              <Button size="xs" variant="outline" onClick={() => setEditing(null)}>
                <T>Cancel</T>
              </Button>
            </div>
          </div>
        ) : (
          renderBody(entry.id, entry.body, entry.mentions, replies.get(entry.id), under)
        )}
      </div>
    );
  };

  /** A conversation: its first comment, and the replies set in under it. */
  const renderThread = ({ root, replies: answers }: WorkCommentThread<WorkComment>) => (
    <FdCard key={root.id}>
      {renderComment(root)}
      {answers.length === 0 ? null : (
        <div
          role="group"
          aria-label={gt`Replies to ${{ author: authorOf(root) }}`}
          className="ms-1 space-y-3 border-s-2 ps-3 pt-1"
        >
          {answers.map((answer) => renderComment(answer, root))}
        </div>
      )}
    </FdCard>
  );
  const threads = new Map(workCommentThreads(shown).map((thread) => [thread.root.id, thread]));

  return (
    <WorkPanelSection
      title={<T>Comments</T>}
      label={gt`Comments`}
      status={
        shown.length === 0 || olderLeft ? undefined : (
          <span className="text-muted-foreground text-xs tabular-nums">{shown.length}</span>
        )
      }
    >
      {olderLeft ? (
        cursor === undefined ? (
          <p className="text-muted-foreground text-xs">
            <T>Older comments are not shown.</T>
          </p>
        ) : (
          <Button
            size="xs"
            variant="ghost"
            disabled={loadingOlder}
            onClick={() => void loadOlder()}
          >
            <T>Show older comments</T>
          </Button>
        )
      ) : null}
      <div ref={listRef} className="space-y-2">
        {shown.length === 0 ? (
          commentBox || unsent.length > 0 ? null : (
            <p className="text-muted-foreground text-sm">
              <T>No comments yet.</T>
            </p>
          )
        ) : (
          workCommentRuns([...threads.values()].map(({ root }) => root)).map((run) => {
            const [first] = run;
            const last = run.at(-1);
            if (!first || !last) return null;
            const runThreads = run.flatMap(({ id }) => threads.get(id) ?? []);
            if (run.length === 1) return runThreads.map(renderThread);
            return (
              <FdFold
                key={first.id}
                summary={
                  <span className="min-w-0 truncate">
                    {workCommentDisplayText(last.body)} · <FdRelativeTime at={last.createdAt} />
                  </span>
                }
              >
                <div className="space-y-2 pt-2">{runThreads.map(renderThread)}</div>
              </FdFold>
            );
          })
        )}
        {unsent.map((entry) => (
          <FdCard key={entry.key} aria-busy="true" className="opacity-60">
            <p className="truncate text-muted-foreground text-xs">
              {gt({ context: "the author of a comment being posted" })`You`} ·{" "}
              {gt({ context: "a comment being posted" })`Sending…`}
            </p>
            {renderBody(entry.key, entry.body, entry.mentions, workReplyQuoted(entry.body, shown))}
          </FdCard>
        ))}
      </div>
      {error === null ? null : (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
      {commentBox ? (
        // Pinned to the panel's bottom edge while Comments is on screen; in the flow below the
        // list, so the list keeps room for it and it never covers the last comment.
        <div
          ref={boxRef}
          data-pinned
          className="sticky bottom-0 z-10 -mx-4 space-y-2 border-t bg-background px-4 py-2"
        >
          {replyTo === undefined ? null : (
            <div className="flex min-w-0 items-center gap-1 border-l-2 pl-2 text-xs">
              <button
                type="button"
                className="min-w-0 flex-1 cursor-pointer truncate text-left text-muted-foreground hover:text-foreground"
                onClick={() => commentRow(replyTo.id)?.scrollIntoView({ block: "nearest" })}
              >
                <T context="followed by the author and first line of the comment a reply answers">
                  Replying to <Var>{authorOf(replyTo)}</Var>:{" "}
                  <Var>{workCommentPreview(replyTo.body)}</Var>
                </T>
              </button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Cancel reply`}
                onClick={dismissReply}
              >
                <XIcon />
              </Button>
            </div>
          )}
          <WorkMentionTextarea
            environmentId={environmentId}
            item={item}
            aria-label={gt`New comment`}
            placeholder={gt`Add a comment`}
            value={draft}
            {...(focused || draft.length > 0 ? {} : { rows: 1 })}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onValueChange={(body) =>
              saved.update((current) =>
                body.length > 0
                  ? { ...current, body }
                  : current.replyTo === undefined
                    ? EMPTY_DRAFT
                    : { ...EMPTY_DRAFT, replyTo: current.replyTo },
              )
            }
            onMention={(person) =>
              saved.update((current) => ({ ...current, mentions: [...current.mentions, person] }))
            }
            onKeyDown={shortcuts(
              () => void addComment(),
              replyTo !== undefined && draft.length === 0 ? dismissReply : undefined,
            )}
          />
          {notified.length === 0 ? null : (
            <p className="truncate text-muted-foreground text-xs">
              <T context="followed by the names of the people a comment mentions">
                Notifies: <Var>{notified.map((person) => person.label).join(", ")}</Var>
              </T>
            </p>
          )}
          {draft.length === 0 ? null : (
            <div className="flex items-center gap-2">
              <Button
                size="xs"
                disabled={pending || draft.trim().length === 0}
                onClick={() => void addComment()}
              >
                <T context="verb, posts the comment">Comment</T>
              </Button>
              <span className="shrink-0 text-muted-foreground text-xs">
                <T context="keyboard shortcut hint beside the Comment button">
                  <Var>{mac ? "⌘ Enter" : "Ctrl Enter"}</Var> to send
                </T>
              </span>
              {commentEdits ? null : (
                <span className="text-muted-foreground text-xs">
                  {item.url ? (
                    <T>
                      Comments are added only; edit them in <Var>{sourceName}</Var>.
                    </T>
                  ) : (
                    <T>Comments are added only.</T>
                  )}
                </span>
              )}
            </div>
          )}
        </div>
      ) : null}
      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open && !pending) setDeleting(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Delete this comment?</T>
            </AlertDialogTitle>
            {deleting === null ? null : (
              <figure className="space-y-0.5 border-l-2 pl-3 text-sm">
                <figcaption className="text-muted-foreground text-xs">
                  {deleting.author?.label ?? gt({ context: "unknown comment author" })`Unknown`} ·{" "}
                  <FdRelativeTime at={deleting.createdAt} />
                </figcaption>
                <blockquote className="wrap-anywhere">
                  {workCommentPreview(deleting.body)}
                </blockquote>
              </figure>
            )}
            <AlertDialogDescription>
              <T>
                It is deleted in <Var>{sourceName}</Var> too. This cannot be undone.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError === null ? null : (
            <p role="alert" className="px-6 pb-4 text-destructive text-xs">
              {deleteError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button size="sm" variant="outline" disabled={pending} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              size="sm"
              variant="destructive"
              disabled={pending}
              onClick={() => void confirmDelete()}
            >
              {pending ? (
                <T context="a comment delete is running">Deleting…</T>
              ) : (
                <T>Delete comment</T>
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </WorkPanelSection>
  );
}
