import {
  editWorkProposalEntry,
  moveWorkProposalEntry,
  removeWorkProposalEntry,
  selectWorkProposalEntry,
  toggleWorkProposalAfter,
  workItemLinkTarget,
  workProposalAfterChoices,
  workProposalAfterLabel,
  workProposalDraftState,
  workProposalEstimateForm,
  workProposalEstimateValid,
  workProposalItemTitle,
  workProposalNeighbors,
  workProposalNotTriedLabel,
  workProposalPositionLabel,
  workProposalRemovable,
  type WorkProposalRow,
  workProposalRows,
  workProposalSave,
  workProposalShowsTypes,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { WorkProposal, WorkProposalEntryId } from "@t3tools/contracts/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, type M } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, CircleAlertIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { type RightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  PROPOSAL_ITEM_SURFACE_ID,
  openWorkProposalItem,
  useWorkProposalDraft,
} from "./proposalDraft";
import {
  useWorkReadable,
  useWorkSupport,
  useWorkWritable,
  workCommands,
  workEnvironment,
} from "./state";
import { WorkMarkdown } from "./WorkMarkdown";

export type ProposalItemSurface = Extract<RightPanelSurface, { kind: "proposal-item" }>;

/** The proposal tab's title, from the item's place when it was chosen. */
export const proposalItemTabTitle = (surface: ProposalItemSurface, resolve: M) =>
  workProposalItemTitle(surface.position, resolve);

/**
 * One proposed item of a thread, beside it in the right panel, to read at full height and edit.
 * Its edits go to the draft the card saves. Gone with its proposal or item, the tab closes.
 */
export function ProposalItemPanel({
  panelRef,
  surface,
}: {
  /** The thread whose panel holds the tab. */
  readonly panelRef: ScopedThreadRef;
  readonly surface: ProposalItemSurface;
}) {
  const { environmentId } = panelRef;
  const readable = useWorkReadable(environmentId);
  const support = useWorkSupport().get(environmentId);
  const supported = readable && support?.features.has("proposals") === true;
  const query = useEnvironmentQuery(
    supported
      ? workEnvironment.proposal({
          environmentId,
          input: { threadId: ThreadId.make(surface.threadId) },
        })
      : null,
  );
  if (!supported) return null;
  // Still loading: the proposal may yet come.
  if (query.data === null) return null;
  const proposal = query.data.proposal;
  if (proposal === null || proposal.id !== surface.proposalId || proposal.state !== "open") {
    return <ClosesItself panelRef={panelRef} />;
  }
  return <ProposalItem panelRef={panelRef} surface={surface} proposal={proposal} />;
}

function ClosesItself({ panelRef }: { readonly panelRef: ScopedThreadRef }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the tab outlived its proposal or item; closing it is a write to the panel store, not derived state.
  useEffect(() => {
    useRightPanelStore.getState().closeSurface(panelRef, PROPOSAL_ITEM_SURFACE_ID);
  }, [panelRef]);
  return null;
}

function ProposalItem({
  panelRef,
  surface,
  proposal,
}: {
  readonly panelRef: ScopedThreadRef;
  readonly surface: ProposalItemSurface;
  readonly proposal: WorkProposal;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { environmentId } = panelRef;
  const threadId = ThreadId.make(surface.threadId);
  const saveProposal = useAtomCommand(workCommands.saveProposal);
  const canSave = useWorkWritable(environmentId, workCommands.saveProposal, "proposals");
  const sources = useEnvironmentQuery(
    workEnvironment.sources({ environmentId, input: { includeDisconnected: true } }),
  ).data?.sources;
  const source = sources?.find((each) => each.sourceId === proposal.sourceId);
  const { draft, edit, settle } = useWorkProposalDraft(environmentId, proposal);
  // The entry whose editors are open; choosing another item shows that one rendered.
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows = workProposalRows(draft);
  const place = workProposalNeighbors(rows, surface.entryId as WorkProposalEntryId);
  if (place === null) return <ClosesItself panelRef={panelRef} />;
  const row = rows[place.position - 1]!;
  const { entry, state } = row;
  const id = entry.id;
  const created = state._tag === "created" ? state : null;
  const editable = canSave && !saving && created === null;
  const isEditing = editable && editing === id;
  const showsTypes = workProposalShowsTypes(source?.kind, proposal);
  const estimateValid = workProposalEstimateValid(entry.estimate);
  const after = workProposalAfterLabel(row.after, messages);
  const choices = workProposalAfterChoices(draft, id);
  const save = workProposalSave(draft, messages);
  const edited = workProposalDraftState(draft) === "edited";

  const show = (target: Pick<WorkProposalRow, "entry" | "position"> | undefined) => {
    if (target !== undefined) openWorkProposalItem(panelRef, threadId, proposal.id, target);
  };
  const move = (offset: -1 | 1) => {
    edit((current) => moveWorkProposalEntry(current, id, offset));
    show({ entry, position: place.position + offset });
  };
  const submit = async () => {
    if (save._tag !== "Save") return;
    setSaving(true);
    setError(null);
    const outcome = workWriteOutcome(await saveProposal({ environmentId, input: save.input }));
    setSaving(false);
    if (outcome._tag === "success") settle(outcome.value);
    else if (outcome._tag !== "candidates") setError(outcome.message);
  };

  return (
    <div className="flex h-full min-h-0 flex-col text-sm" aria-label={gt`Proposed item`}>
      <div className="space-y-2 border-border/60 border-b px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-muted-foreground text-xs tabular-nums">
            {workProposalPositionLabel(place.position, place.count, messages)}
          </span>
          <Button
            size="xs"
            variant="ghost"
            disabled={place.previous === null}
            onClick={() => show(rows[place.position - 2])}
          >
            <T>Previous</T>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={place.next === null}
            onClick={() => show(rows[place.position])}
          >
            <T>Next</T>
          </Button>
          <span className="flex-1" />
          {canSave && created === null ? (
            <label className="flex items-center gap-2 text-xs">
              <Switch
                size="sm"
                checked={entry.selected}
                disabled={!editable}
                onCheckedChange={(checked) =>
                  edit((current) => selectWorkProposalEntry(current, id, checked === true))
                }
              />
              <T>Include</T>
            </label>
          ) : null}
          {editable ? (
            <Button size="xs" variant="outline" onClick={() => setEditing(isEditing ? null : id)}>
              {isEditing ? gt`Done` : gt`Edit`}
            </Button>
          ) : null}
          {canSave && edited ? (
            <Button
              size="xs"
              disabled={saving || save._tag !== "Save"}
              onClick={() => void submit()}
            >
              {saving ? gt`Saving…` : gt`Save`}
            </Button>
          ) : null}
        </div>
        {isEditing ? (
          <div className="space-y-2 text-xs">
            <label className="block space-y-1">
              <span className="text-muted-foreground">
                {gt({ context: "a proposed item's title" })`Title`}
              </span>
              <Input
                size="sm"
                value={entry.title}
                onChange={(event) => {
                  const title = event.target.value;
                  edit((current) => editWorkProposalEntry(current, id, { title }));
                }}
              />
            </label>
            {showsTypes ? (
              <label className="block space-y-1">
                <span className="text-muted-foreground">
                  {gt({ context: "a proposed item's issue type" })`Type`}
                </span>
                <Input
                  size="sm"
                  value={entry.type ?? ""}
                  onChange={(event) => {
                    const type = event.target.value;
                    edit((current) => editWorkProposalEntry(current, id, { type }));
                  }}
                />
              </label>
            ) : null}
            {showsTypes ? (
              <label className="block space-y-1">
                <span className="text-muted-foreground">
                  {gt({ context: "a proposed item's time estimate" })`Estimate`}
                </span>
                <Input
                  size="sm"
                  value={entry.estimate ?? ""}
                  aria-invalid={estimateValid ? undefined : true}
                  onChange={(event) => {
                    const estimate = event.target.value;
                    edit((current) => editWorkProposalEntry(current, id, { estimate }));
                  }}
                />
                {estimateValid ? null : (
                  <span className="block text-destructive">
                    {workProposalEstimateForm(messages)}
                  </span>
                )}
              </label>
            ) : null}
            {rows.length > 1 ? (
              <fieldset className="space-y-1">
                <legend className="text-muted-foreground">
                  <T>Comes after</T>
                </legend>
                {rows
                  .filter((other) => other.entry.id !== id)
                  .map((other) => (
                    <label key={other.entry.id} className="flex min-w-0 items-center gap-2">
                      <Checkbox
                        checked={entry.after.includes(other.entry.id)}
                        disabled={
                          !entry.after.includes(other.entry.id) && !choices.includes(other.entry.id)
                        }
                        onCheckedChange={() =>
                          edit((current) => toggleWorkProposalAfter(current, id, other.entry.id))
                        }
                      />
                      <span className="min-w-0 truncate">
                        {other.position}. {other.entry.title}
                      </span>
                    </label>
                  ))}
              </fieldset>
            ) : null}
            <div className="flex gap-1">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Move item ${{ position: place.position }} up`}
                disabled={place.previous === null}
                onClick={() => move(-1)}
              >
                <ArrowUpIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Move item ${{ position: place.position }} down`}
                disabled={place.next === null}
                onClick={() => move(1)}
              >
                <ArrowDownIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost-destructive"
                aria-label={gt`Remove item ${{ position: place.position }}`}
                disabled={!workProposalRemovable(draft, id)}
                onClick={() => edit((current) => removeWorkProposalEntry(current, id))}
              >
                <XIcon />
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-1">
            <h2 className="break-words font-medium text-base">{entry.title}</h2>
            {(showsTypes && entry.type !== undefined) || after !== null ? (
              <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
                {showsTypes && entry.type !== undefined ? (
                  <Badge variant="outline">{entry.type}</Badge>
                ) : null}
                {after !== null ? <span>{after}</span> : null}
              </div>
            ) : null}
          </div>
        )}
        {created !== null ? (
          <div className="flex items-center gap-2 text-xs">
            <span className="font-mono">{created.key}</span>
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                void navigate(
                  workItemLinkTarget({
                    environmentId,
                    projectId: proposal.projectId,
                    ref: created.ref,
                  }),
                )
              }
            >
              <T>Open in Work</T>
            </Button>
          </div>
        ) : null}
        {state._tag === "failed" ? (
          <p className="text-destructive text-xs">{state.message}</p>
        ) : state._tag === "notTried" ? (
          <p className="text-muted-foreground text-xs">
            {workProposalNotTriedLabel(state.dependency, messages)}
          </p>
        ) : null}
        {save._tag === "Invalid" && edited ? (
          <p className="text-destructive text-xs">{save.message}</p>
        ) : null}
        {error !== null ? (
          <Alert variant="error">
            <CircleAlertIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {isEditing ? (
          <label className="block space-y-1 text-xs">
            <span className="text-muted-foreground">
              {gt({ context: "a proposed item's body" })`Description`}
            </span>
            <Textarea
              size="sm"
              rows={16}
              value={entry.body}
              onChange={(event) => {
                const body = event.target.value;
                edit((current) => editWorkProposalEntry(current, id, { body }));
              }}
            />
          </label>
        ) : entry.body.trim().length > 0 ? (
          <WorkMarkdown text={entry.body} environmentId={environmentId} />
        ) : (
          <p className="text-muted-foreground text-xs">
            <T>No description.</T>
          </p>
        )}
      </div>
    </div>
  );
}
