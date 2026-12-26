import { useAtomValue } from "@effect/atom-react";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  AgentReviewConcern,
  AgentReviewProposal,
  AgentReviewSeverity,
} from "@t3tools/contracts/fd/agent-review";
import { T, useGT, type M, msg } from "gt-react";
import { CircleAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { Toggle } from "../../components/ui/toggle";
import { type RightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { concernDiffLines, concernLocation, tickedConcernIds } from "./logic";
import { ConcernState, SEVERITIES, SeverityBadge, useReviewWrite, useSeverityLabel } from "./parts";
import {
  REVIEW_CONCERN_SURFACE_ID,
  setConcernTicked,
  useShownProposal,
  useUnticked,
} from "./drafts";
import {
  agentReviewCommands,
  agentReviewEnvironment,
  pullRequestPatchAtom,
  useAgentReviewSupported,
  useAgentReviewWritable,
} from "./state";

export type ReviewConcernSurface = Extract<RightPanelSurface, { kind: "review-concern" }>;

/** The concern tab's title, from the concern's place when it was chosen. */
export const reviewConcernTabTitle = (surface: ReviewConcernSurface, resolve: M) =>
  resolve(msg`Concern ${{ position: surface.position }}`);

/**
 * One concern of a thread's review, beside it in the right panel: its diff lines, full text and
 * suggested fix, with Edit for its text, severity and line. Gone with its review, the tab closes.
 */
export function ReviewConcernPanel({
  panelRef,
  surface,
}: {
  readonly panelRef: ScopedThreadRef;
  readonly surface: ReviewConcernSurface;
}) {
  const { environmentId } = panelRef;
  const supported = useAgentReviewSupported(environmentId);
  const query = useEnvironmentQuery(
    supported
      ? agentReviewEnvironment.proposal({
          environmentId,
          input: { threadId: ThreadId.make(surface.threadId) },
        })
      : null,
  );
  const proposal = useShownProposal(environmentId, query.data?.proposal ?? null);
  if (!supported) return null;
  if (query.data === null) return null;
  if (proposal === null || proposal.id !== surface.proposalId || proposal.state !== "open") {
    return <ClosesItself panelRef={panelRef} />;
  }
  const position = proposal.concerns.findIndex((each) => each.id === surface.concernId);
  if (position === -1) return <ClosesItself panelRef={panelRef} />;
  return (
    <ConcernDetail
      key={surface.concernId}
      panelRef={panelRef}
      surface={surface}
      proposal={proposal}
      position={position}
    />
  );
}

function ClosesItself({ panelRef }: { readonly panelRef: ScopedThreadRef }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the tab outlived its review or concern; closing it is a write to the panel store, not derived state.
  useEffect(() => {
    useRightPanelStore.getState().closeSurface(panelRef, REVIEW_CONCERN_SURFACE_ID);
  }, [panelRef]);
  return null;
}

interface ConcernForm {
  readonly severity: AgentReviewSeverity;
  readonly line: string;
  readonly body: string;
}

const formOf = (concern: AgentReviewConcern): ConcernForm => ({
  severity: concern.severity,
  line: concern.line === null ? "" : String(concern.line),
  body: concern.body,
});

/** The edited line: null for the whole file, undefined when it is not a line number. */
const formLine = (line: string): number | null | undefined => {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value > 0 ? value : undefined;
};

function ConcernDetail({
  panelRef,
  surface,
  proposal,
  position,
}: {
  readonly panelRef: ScopedThreadRef;
  readonly surface: ReviewConcernSurface;
  readonly proposal: AgentReviewProposal;
  readonly position: number;
}) {
  const gt = useGT();
  const severityLabel = useSeverityLabel();
  const { environmentId } = panelRef;
  const threadRef = { environmentId, threadId: ThreadId.make(surface.threadId) };
  const concern = proposal.concerns[position]!;
  const count = proposal.concerns.length;
  const edit = useAtomCommand(agentReviewCommands.edit, { reportFailure: false });
  const setDiscarded = useAtomCommand(agentReviewCommands.setDiscarded, { reportFailure: false });
  const canEdit = useAgentReviewWritable(environmentId, agentReviewCommands.edit);
  const canDiscard = useAgentReviewWritable(environmentId, agentReviewCommands.setDiscarded);
  const canPost = useAgentReviewWritable(environmentId, agentReviewCommands.post);
  const canFix = useAgentReviewWritable(environmentId, agentReviewCommands.fix);
  const settle = useReviewWrite(threadRef);
  const unticked = useUnticked(environmentId, proposal.id);
  const ticked = tickedConcernIds(proposal, unticked).includes(concern.id);
  const { projectId, repository, number } = proposal.pullRequest;
  const patch = useAtomValue(
    pullRequestPatchAtom(
      JSON.stringify({
        target: { environmentId, input: { projectId, repository, number } },
        file: concern.file,
      }),
    ),
  );
  const diffLines = patch === null ? [] : concernDiffLines(patch, concern);
  const [form, setForm] = useState<ConcernForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const proposed = concern.state.type === "proposed";
  const discarded = concern.state.type === "discarded";
  const editable = canEdit && (proposed || discarded) && !saving;
  const line = form === null ? undefined : formLine(form.line);
  const writeBase = { proposalId: proposal.id, expectedRevision: proposal.revision };

  const show = (index: number) => {
    const target = proposal.concerns[index];
    if (target === undefined) return;
    useRightPanelStore.getState().openProposalItem(panelRef, {
      ...surface,
      concernId: target.id,
      position: index + 1,
    });
  };
  const save = async () => {
    if (form === null || line === undefined || form.body.trim().length === 0) return;
    setSaving(true);
    setError(null);
    const message = settle(
      await edit({
        environmentId,
        input: {
          ...writeBase,
          concern: {
            id: concern.id,
            severity: form.severity,
            file: concern.file,
            line,
            side: concern.side,
            body: form.body.trim(),
          },
        },
      }),
    );
    setSaving(false);
    setError(message);
    if (message === null) setForm(null);
  };
  const discard = async (value: boolean) => {
    setSaving(true);
    setError(null);
    const message = settle(
      await setDiscarded({
        environmentId,
        input: { ...writeBase, concernIds: [concern.id], discarded: value },
      }),
    );
    setSaving(false);
    setError(message);
  };

  return (
    <div className="flex h-full min-h-0 flex-col text-sm" aria-label={gt`Review concern`}>
      <div className="space-y-2 border-border/60 border-b px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-muted-foreground text-xs tabular-nums">
            {gt`${{ position: position + 1 }} of ${{ count }}`}
          </span>
          <Button
            size="xs"
            variant="ghost"
            disabled={position === 0}
            onClick={() => show(position - 1)}
          >
            <T>Previous</T>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={position === count - 1}
            onClick={() => show(position + 1)}
          >
            <T>Next</T>
          </Button>
          <span className="flex-1" />
          {(canPost || canFix) && proposed ? (
            <label className="flex items-center gap-2 text-xs">
              <Switch
                size="sm"
                checked={ticked}
                onCheckedChange={(checked) =>
                  setConcernTicked(environmentId, proposal.id, concern.id, checked === true)
                }
              />
              <T>Include</T>
            </label>
          ) : null}
          {editable ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => setForm(form === null ? formOf(concern) : null)}
            >
              {form === null ? gt`Edit` : gt`Cancel`}
            </Button>
          ) : null}
          {canDiscard && (proposed || discarded) ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={saving}
              onClick={() => void discard(!discarded)}
            >
              {discarded ? gt`Restore` : gt`Discard`}
            </Button>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <SeverityBadge severity={concern.severity} />
          <span className="min-w-0 truncate font-mono">{concernLocation(concern)}</span>
          <ConcernState threadRef={threadRef} proposal={proposal} concern={concern} />
        </div>
        {form !== null ? (
          <div className="space-y-2 text-xs" role="group" aria-label={gt`Edit the concern`}>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={gt`Severity`}>
              {SEVERITIES.map((severity) => (
                <Toggle
                  key={severity}
                  size="xs"
                  variant="outline"
                  pressed={form.severity === severity}
                  onPressedChange={() => setForm({ ...form, severity })}
                >
                  {severityLabel(severity)}
                </Toggle>
              ))}
            </div>
            <label className="block space-y-1">
              <span className="text-muted-foreground">
                {gt({ context: "a review concern's line in its file" })`Line`}
              </span>
              <Input
                size="sm"
                inputMode="numeric"
                placeholder={gt`Whole file`}
                value={form.line}
                aria-invalid={line === undefined ? true : undefined}
                onChange={(event) => setForm({ ...form, line: event.target.value })}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-muted-foreground">
                {gt({ context: "a review concern's text" })`Text`}
              </span>
              <Textarea
                size="sm"
                rows={8}
                value={form.body}
                onChange={(event) => setForm({ ...form, body: event.target.value })}
              />
            </label>
            <Button
              size="xs"
              disabled={saving || line === undefined || form.body.trim().length === 0}
              onClick={() => void save()}
            >
              {saving ? gt`Saving…` : gt`Save`}
            </Button>
          </div>
        ) : null}
        {error !== null ? (
          <Alert variant="error">
            <CircleAlertIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-2">
        {diffLines.length > 0 ? (
          <pre
            className="overflow-x-auto rounded-md border border-border/60 font-mono text-xs"
            aria-label={gt`Diff lines`}
          >
            {diffLines.map((each) => (
              <div
                key={`${each.kind}:${each.line}`}
                className={`flex gap-2 px-2 ${each.kind === "add" ? "bg-success/8" : each.kind === "remove" ? "bg-destructive/8" : ""} ${each.target ? "font-semibold" : ""}`}
              >
                <span className="w-8 shrink-0 text-right text-muted-foreground tabular-nums">
                  {each.line}
                </span>
                <span>{each.kind === "add" ? "+" : each.kind === "remove" ? "-" : " "}</span>
                <span className="whitespace-pre">{each.text}</span>
              </div>
            ))}
          </pre>
        ) : null}
        <p className="whitespace-pre-wrap break-words">{concern.body}</p>
        {concern.suggestedFix !== undefined ? (
          <div className="space-y-1">
            <h4 className="font-medium text-xs">
              <T>Suggested fix</T>
            </h4>
            <pre className="overflow-x-auto whitespace-pre-wrap rounded-md bg-muted/40 p-2 font-mono text-xs">
              {concern.suggestedFix}
            </pre>
          </div>
        ) : null}
      </div>
    </div>
  );
}
