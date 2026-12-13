import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { workSettingsLinkLabel } from "@t3tools/client-runtime/fd/work-management";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentProject,
  threadRuntimeIsActive,
} from "@t3tools/client-runtime/state/shell";
import type { PullRequestReviewVerdict, ScopedThreadRef } from "@t3tools/contracts";
import type {
  AgentReviewConcern,
  AgentReviewProposal,
  AgentReviewWriteResult,
} from "@t3tools/contracts/fd/agent-review";
import { select, T, useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  TriangleAlertIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { Atom } from "effect/reactivity";
import { useState } from "react";

import { changeRequestTermKind } from "../../components/pullRequest/changeRequestTerm";
import { Alert, AlertAction, AlertDescription } from "../../components/ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Textarea } from "../../components/ui/textarea";
import { Toggle } from "../../components/ui/toggle";
import { m } from "../../i18n/messages";
import { newMessageId } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { useProject, useThreadShell } from "../../state/entities";
import { pullRequestEnvironment } from "../../state/pullRequests";
import { useEnvironmentQuery } from "../../state/query";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useSavedPrompts } from "../saved-prompts";
import {
  concernFirstLine,
  concernLocation,
  concernsWithChangedLines,
  fixLandsOnAnotherAuthor,
  reviewChangeMessage,
  reviewHeadMoved,
  shortSha,
  tickedConcernIds,
} from "./logic";
import { ConcernState, SeverityBadge, useReviewWrite, useVerdictLabel } from "./parts";
import {
  REVIEW_CONCERN_SURFACE_ID,
  setConcernTicked,
  useShownConcern,
  useShownProposal,
  useUnticked,
} from "./drafts";
import {
  agentReviewCommands,
  agentReviewEnvironment,
  commitsSinceReviewAtom,
  useAgentReviewSupported,
  useAgentReviewWritable,
} from "./state";
import { useStartReview } from "./useAgentReviewStart";

type Pending = "summary" | "post" | "fix" | "close" | "discard";

const VERDICTS: ReadonlyArray<PullRequestReviewVerdict> = ["comment", "approve", "request-changes"];
const UNSCROLLED_ROWS = 12;

/**
 * The review an agent proposed in this thread, above its composer, for the owner to edit, then
 * post to the pull request or hand to a fix thread. Renders nothing without an open review or on
 * a server without Agent review.
 */
export function ThreadReviewCard({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  if (!useAgentReviewSupported(threadRef.environmentId)) return null;
  return <ThreadReview threadRef={threadRef} />;
}

function ThreadReview({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const query = useEnvironmentQuery(
    agentReviewEnvironment.proposal({ environmentId, input: { threadId } }),
  );
  const proposal = useShownProposal(environmentId, query.data?.proposal ?? null);
  if (proposal === null || proposal.state !== "open") return null;
  return <ReviewCard key={proposal.id} threadRef={threadRef} proposal={proposal} />;
}

function ReviewCard({
  threadRef,
  proposal,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly proposal: AgentReviewProposal;
}) {
  const gt = useGT();
  const verdictLabel = useVerdictLabel();
  const { environmentId } = threadRef;
  const { projectId, repository, number, headSha } = proposal.pullRequest;
  const reference = { projectId, repository, number };
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const detail = useEnvironmentQuery(
    pullRequestEnvironment.detail({ environmentId, input: reference }),
  ).data;
  const term = changeRequestTermKind(sourceControlClients.get(detail?.provider).changeRequest);
  const moved = reviewHeadMoved(proposal, detail?.headSha);
  const sinceReview = useAtomValue(
    moved
      ? commitsSinceReviewAtom(
          JSON.stringify({ target: { environmentId, input: reference }, reviewedSha: headSha }),
        )
      : NO_COMMITS,
  );
  const changed =
    moved && sinceReview !== null
      ? concernsWithChangedLines(proposal.concerns, sinceReview.patches)
      : NO_IDS;

  const edit = useAtomCommand(agentReviewCommands.edit, { reportFailure: false });
  const setDiscarded = useAtomCommand(agentReviewCommands.setDiscarded, { reportFailure: false });
  const post = useAtomCommand(agentReviewCommands.post, { reportFailure: false });
  const fix = useAtomCommand(agentReviewCommands.fix, { reportFailure: false });
  const close = useAtomCommand(agentReviewCommands.close, { reportFailure: false });
  const canEdit = useAgentReviewWritable(environmentId, agentReviewCommands.edit);
  const canDiscard = useAgentReviewWritable(environmentId, agentReviewCommands.setDiscarded);
  const canPost = useAgentReviewWritable(environmentId, agentReviewCommands.post);
  const canFix = useAgentReviewWritable(environmentId, agentReviewCommands.fix);
  const canClose = useAgentReviewWritable(environmentId, agentReviewCommands.close);
  const canReviewAgain = useAgentReviewWritable(environmentId, agentReviewCommands.start);
  const reviewAgain = useStartReview();
  const settle = useReviewWrite(threadRef);

  const unticked = useUnticked(environmentId, proposal.id);
  const ticked = tickedConcernIds(proposal, unticked);
  const shownConcern = useShownConcern(threadRef, proposal.id);
  const [folded, setFolded] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingSummary, setEditingSummary] = useState(false);
  const [summary, setSummary] = useState(proposal.summary);
  const [verdict, setVerdict] = useState(proposal.verdict);
  const [confirming, setConfirming] = useState<"post" | "fix" | "close" | null>(null);
  const [askingForChanges, setAskingForChanges] = useState(false);
  const busy = pending !== null;
  const writeBase = { proposalId: proposal.id, expectedRevision: proposal.revision };

  const run = async (
    kind: Pending,
    call: () => Promise<AtomCommandResult<AgentReviewWriteResult | AgentReviewProposal, unknown>>,
  ) => {
    setPending(kind);
    setError(null);
    const message = settle(await call());
    setPending(null);
    setError(message);
    return message === null;
  };
  const saveSummary = async () => {
    const trimmed = summary.trim();
    if (trimmed.length === 0) return;
    const saved = await run("summary", () =>
      edit({ environmentId, input: { ...writeBase, summary: trimmed, verdict } }),
    );
    if (saved) setEditingSummary(false);
  };
  const discard = (concern: AgentReviewConcern, discarded: boolean) =>
    void run("discard", () =>
      setDiscarded({
        environmentId,
        input: { ...writeBase, concernIds: [concern.id], discarded },
      }),
    );
  const postTicked = async () => {
    setConfirming(null);
    if (ticked.length === 0) return;
    await run("post", () => post({ environmentId, input: { ...writeBase, concernIds: ticked } }));
  };
  const fixTicked = async () => {
    setConfirming(null);
    if (ticked.length === 0) return;
    await run("fix", () => fix({ environmentId, input: { ...writeBase, concernIds: ticked } }));
  };
  const closeReview = async () => {
    setConfirming(null);
    const closed = await run("close", () =>
      close({ environmentId, input: { proposalId: proposal.id } }),
    );
    if (closed) useRightPanelStore.getState().closeSurface(threadRef, REVIEW_CONCERN_SURFACE_ID);
  };
  const askFix = () => {
    if (fixLandsOnAnotherAuthor(detail ?? null)) setConfirming("fix");
    else void fixTicked();
  };
  const askClose = () => {
    if (ticked.length > 0) setConfirming("close");
    else void closeReview();
  };
  const openConcern = (concern: AgentReviewConcern, position: number) =>
    useRightPanelStore.getState().openProposalItem(threadRef, {
      id: REVIEW_CONCERN_SURFACE_ID,
      kind: "review-concern",
      threadId: threadRef.threadId,
      proposalId: proposal.id,
      concernId: concern.id,
      position,
    });

  return (
    <section
      className="space-y-2 border-border/60 border-b px-3 py-2 text-sm"
      aria-label={gt`Agent review`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-expanded={!folded}
          aria-label={folded ? gt`Show the review` : gt`Fold the review`}
          onClick={() => setFolded(!folded)}
        >
          {folded ? <ChevronRightIcon /> : <ChevronDownIcon />}
        </Button>
        <h3 className="shrink-0 font-medium">
          {gt`Agent review · ${{ count: proposal.concerns.length }}`}
        </h3>
        <Badge variant={proposal.verdict === "request-changes" ? "error" : "outline"}>
          {verdictLabel(proposal.verdict)}
        </Badge>
        <span className="min-w-0 truncate font-mono text-muted-foreground text-xs">
          {gt`at ${{ head: shortSha(headSha) }}`}
        </span>
      </div>
      {folded ? null : (
        <>
          {moved ? (
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertDescription>
                {changed.size > 0
                  ? gt`New commits were pushed since this review. Concerns whose lines changed: ${{ count: changed.size }}.`
                  : gt`New commits were pushed since this review.`}
              </AlertDescription>
              {canReviewAgain ? (
                <AlertAction>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={reviewAgain.starting}
                    onClick={() => void reviewAgain.start({ environmentId, ...reference })}
                  >
                    <T>Review again</T>
                  </Button>
                </AlertAction>
              ) : null}
            </Alert>
          ) : null}
          {error !== null ? (
            <Alert variant="error">
              <CircleAlertIcon />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {editingSummary ? (
            <div className="space-y-2" role="group" aria-label={gt`Edit the summary`}>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={gt`Verdict`}>
                {VERDICTS.map((each) => (
                  <Toggle
                    key={each}
                    size="xs"
                    variant="outline"
                    pressed={verdict === each}
                    onPressedChange={() => setVerdict(each)}
                  >
                    {verdictLabel(each)}
                  </Toggle>
                ))}
              </div>
              <Textarea
                aria-label={gt`Summary`}
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
              />
              <div className="flex gap-2">
                <Button
                  size="xs"
                  disabled={busy || summary.trim().length === 0}
                  onClick={() => void saveSummary()}
                >
                  {pending === "summary" ? gt`Saving…` : gt`Save`}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setEditingSummary(false)}>
                  <T>Cancel</T>
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex min-w-0 items-start gap-2 text-xs">
              <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">{proposal.summary}</p>
              {canEdit ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setSummary(proposal.summary);
                    setVerdict(proposal.verdict);
                    setEditingSummary(true);
                  }}
                >
                  <T>Edit</T>
                </Button>
              ) : null}
            </div>
          )}
          {proposal.checks.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5 text-xs" aria-label={gt`Checks`}>
              {proposal.checks.map((check) => (
                <li key={check.name} aria-description={check.note || undefined}>
                  <Badge
                    variant={
                      check.result === "passed"
                        ? "success"
                        : check.result === "failed"
                          ? "error"
                          : "outline"
                    }
                  >
                    {check.result === "passed"
                      ? gt`${{ name: check.name }} passed`
                      : check.result === "failed"
                        ? gt`${{ name: check.name }} failed`
                        : gt`${{ name: check.name }} not run`}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : null}
          {proposal.notVerified.length > 0 ? (
            <div className="text-muted-foreground text-xs">
              <span className="font-medium">
                <T>Not verified:</T>
              </span>
              <ul className="list-disc pl-4" aria-label={gt`Not verified`}>
                {proposal.notVerified.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <ol
            className={
              proposal.concerns.length > UNSCROLLED_ROWS ? "max-h-84 overflow-y-auto" : undefined
            }
            aria-label={gt`Concerns`}
          >
            {proposal.concerns.map((concern, index) => (
              <ConcernRow
                key={concern.id}
                threadRef={threadRef}
                proposal={proposal}
                concern={concern}
                ticked={ticked.includes(concern.id)}
                changed={changed.has(concern.id)}
                shown={shownConcern === concern.id}
                selectable={canPost || canFix}
                discardable={canDiscard && !busy}
                onShow={() => openConcern(concern, index + 1)}
                onTick={(value) => setConcernTicked(environmentId, proposal.id, concern.id, value)}
                onDiscard={(value) => discard(concern, value)}
              />
            ))}
          </ol>
          <div className="flex flex-wrap items-center gap-2">
            {canPost ? (
              <Button
                size="xs"
                disabled={busy || ticked.length === 0}
                onClick={() => setConfirming("post")}
              >
                {pending === "post"
                  ? gt`Posting…`
                  : gt`Post ${{ count: ticked.length }} to ${select({ term }, { mr: "MR", cr: "change request", other: "PR" })}`}
              </Button>
            ) : null}
            {canFix ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy || ticked.length === 0}
                onClick={askFix}
              >
                {pending === "fix"
                  ? gt`Starting…`
                  : gt`Fix ${{ count: ticked.length }} in a thread`}
              </Button>
            ) : null}
            {canEdit && project !== null ? (
              <Button
                size="xs"
                variant="ghost"
                aria-expanded={askingForChanges}
                onClick={() => setAskingForChanges(true)}
              >
                <T>Ask for changes</T>
              </Button>
            ) : null}
            {canClose ? (
              <Button size="xs" variant="ghost" disabled={busy} onClick={askClose}>
                <T>Close</T>
              </Button>
            ) : null}
          </div>
          {askingForChanges && project !== null ? (
            <ChangeRequestPanel
              threadRef={threadRef}
              project={project}
              proposal={proposal}
              ticked={ticked}
              onClose={() => setAskingForChanges(false)}
            />
          ) : null}
        </>
      )}
      <AlertDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
      >
        <AlertDialogPopup>
          {confirming === "post" ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {gt`Post the ticked concerns to the ${select({ term }, { mr: "MR", cr: "change request", other: "PR" })}?`}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  <T>
                    They are posted as one review with its verdict and summary. Posted comments can
                    only be removed on the host.
                  </T>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose render={<Button variant="outline" />}>
                  <T>Cancel</T>
                </AlertDialogClose>
                <Button disabled={busy} onClick={() => void postTicked()}>
                  <T>Post</T>
                </Button>
              </AlertDialogFooter>
            </>
          ) : confirming === "fix" ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  <T>Fix on someone else's branch?</T>
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {gt`${{ author: detail?.author?.login ?? "" }} opened this ${select({ term }, { mr: "MR", cr: "change request", other: "PR" })}. Pushing the fix would land on their branch.`}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose render={<Button variant="outline" />}>
                  <T>Cancel</T>
                </AlertDialogClose>
                <Button disabled={busy} onClick={() => void fixTicked()}>
                  <T>Fix anyway</T>
                </Button>
              </AlertDialogFooter>
            </>
          ) : confirming === "close" ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  <T>Close the review?</T>
                </AlertDialogTitle>
                <AlertDialogDescription>
                  <T>
                    Some ticked concerns were neither posted nor fixed. Closing leaves them behind;
                    you can review the pull request again.
                  </T>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose render={<Button variant="outline" />}>
                  <T>Keep the review</T>
                </AlertDialogClose>
                <Button disabled={busy} onClick={() => void closeReview()}>
                  <T>Close</T>
                </Button>
              </AlertDialogFooter>
            </>
          ) : null}
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}

const NO_IDS: ReadonlySet<string> = new Set();
const NO_COMMITS = Atom.make((): { readonly patches: ReadonlyArray<string> | null } | null => null);

function ConcernRow({
  threadRef,
  proposal,
  concern,
  ticked,
  changed,
  shown,
  selectable,
  discardable,
  onShow,
  onTick,
  onDiscard,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly proposal: AgentReviewProposal;
  readonly concern: AgentReviewConcern;
  readonly ticked: boolean;
  readonly changed: boolean;
  readonly shown: boolean;
  readonly selectable: boolean;
  readonly discardable: boolean;
  readonly onShow: () => void;
  readonly onTick: (ticked: boolean) => void;
  readonly onDiscard: (discarded: boolean) => void;
}) {
  const gt = useGT();
  const location = concernLocation(concern);
  const proposed = concern.state.type === "proposed";
  const discarded = concern.state.type === "discarded";
  return (
    <li
      data-state={concern.state.type}
      className={`flex h-7 min-w-0 items-center gap-2 rounded-md px-1.5 text-xs ${shown ? "bg-accent text-accent-foreground" : ""} ${discarded ? "opacity-50" : ""}`}
    >
      {selectable && proposed ? (
        <Checkbox
          aria-label={gt`Include ${{ location }}`}
          checked={ticked}
          onCheckedChange={(checked) => onTick(checked === true)}
        />
      ) : null}
      <SeverityBadge severity={concern.severity} />
      <span className="max-w-48 shrink-0 truncate font-mono text-muted-foreground">{location}</span>
      {changed ? (
        <span
          role="img"
          aria-label={gt`Its line changed since the review`}
          className="shrink-0 text-warning"
        >
          <TriangleAlertIcon className="size-3.5" />
        </span>
      ) : null}
      <button
        type="button"
        className={`min-w-0 flex-1 truncate text-left text-sm ${discarded ? "line-through" : ""}`}
        aria-current={shown ? "true" : undefined}
        onClick={onShow}
      >
        {concernFirstLine(concern.body)}
      </button>
      <ConcernState threadRef={threadRef} proposal={proposal} concern={concern} />
      {discardable && (proposed || discarded) ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={discarded ? gt`Restore ${{ location }}` : gt`Discard ${{ location }}`}
          onClick={() => onDiscard(!discarded)}
        >
          {discarded ? <Undo2Icon /> : <XIcon />}
        </Button>
      ) : null}
    </li>
  );
}

/**
 * Ask for changes, as Break down's: the project's saved prompts stacked in the order they are
 * turned on, plus one note, sent to the review thread as one message.
 */
function ChangeRequestPanel({
  threadRef,
  project,
  proposal,
  ticked,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly project: EnvironmentProject;
  readonly proposal: AgentReviewProposal;
  readonly ticked: ReadonlyArray<string>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { prompts, openSettings } = useSavedPrompts(project);
  const thread = useThreadShell(threadRef);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [picked, setPicked] = useState<ReadonlyArray<string>>([]);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pickedTexts = picked.flatMap((id) => {
    const entry = prompts.find((each) => each.id === id);
    return entry === undefined ? [] : [entry.prompt];
  });
  const message = reviewChangeMessage(proposal, ticked, pickedTexts, note);
  const working = thread !== null && threadRuntimeIsActive(thread.runtime);

  const send = async () => {
    if (message === null || thread === null || working) return;
    setSending(true);
    setError(null);
    const result = await startTurn({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        message: { messageId: newMessageId(), role: "user", text: message, attachments: [] },
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        createdAt: new Date().toISOString(),
      },
    });
    setSending(false);
    if (result._tag === "Success") return onClose();
    if (isAtomCommandInterrupted(result)) return;
    setError(
      thrownErrorMessage(squashAtomCommandFailure(result), m) ??
        gt`Could not send the change request.`,
    );
  };

  return (
    <div
      className="space-y-2 rounded-md border border-border/60 p-2"
      aria-label={gt`Ask for changes`}
      role="group"
    >
      {prompts.length === 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
          <span>
            <T>No saved prompts for this project yet.</T>
          </span>
          <Button size="xs" variant="link" onClick={openSettings}>
            {workSettingsLinkLabel("project", messages)}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5" aria-label={gt`Saved prompts`} role="group">
          {prompts.map((entry) => (
            <Toggle
              key={entry.id}
              size="xs"
              variant="outline"
              title={entry.prompt}
              pressed={picked.includes(entry.id)}
              disabled={sending}
              onPressedChange={() =>
                setPicked((current) =>
                  current.includes(entry.id)
                    ? current.filter((id) => id !== entry.id)
                    : [...current, entry.id],
                )
              }
            >
              {entry.name}
            </Toggle>
          ))}
        </div>
      )}
      <Textarea
        aria-label={gt`Anything else to change`}
        placeholder={gt`Anything else to change`}
        value={note}
        disabled={sending}
        onChange={(event) => setNote(event.target.value)}
      />
      {error !== null ? (
        <Alert variant="error">
          <CircleAlertIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          disabled={message === null || thread === null || working || sending}
          onClick={() => void send()}
        >
          {sending ? gt`Sending…` : gt`Send`}
        </Button>
        <Button size="xs" variant="ghost" disabled={sending} onClick={onClose}>
          <T>Cancel</T>
        </Button>
        {working ? (
          <span className="text-muted-foreground text-xs">
            <T>The agent is working. Send once it finishes.</T>
          </span>
        ) : message === null ? (
          <span className="text-muted-foreground text-xs">
            <T>Pick a saved prompt or write what to change.</T>
          </span>
        ) : null}
      </div>
    </div>
  );
}
