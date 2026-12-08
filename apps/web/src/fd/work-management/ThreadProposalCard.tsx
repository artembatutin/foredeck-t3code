import {
  editWorkProposalEntry,
  followWorkProposal,
  keepWorkProposalEdits,
  mergeComposerText,
  moveWorkProposalEntry,
  removeWorkProposalEntry,
  selectWorkProposalEntry,
  settleWorkProposalWrite,
  takeWorkProposal,
  toggleWorkProposalAfter,
  workItemLinkTarget,
  workProposalAfterChoices,
  workProposalAfterLabel,
  workProposalAllCreated,
  workProposalChangeRequest,
  workProposalCloseNeedsConfirm,
  workProposalCreatedLabel,
  workProposalCreateLabel,
  workProposalCreateReady,
  workProposalDraft,
  type WorkProposalDraft,
  workProposalDraftState,
  workProposalHeading,
  workProposalNotTriedLabel,
  workProposalRemovable,
  type WorkProposalRow,
  workProposalRows,
  workProposalSave,
  workProposalShown,
  workProposalShowsTypes,
  workProposalToCreate,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type {
  WorkItemRef,
  WorkProposal,
  WorkProposalId,
} from "@t3tools/contracts/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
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
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { WorkMarkdown } from "./WorkMarkdown";
import {
  useWorkReadable,
  useWorkSupport,
  useWorkWritable,
  workCommands,
  workEnvironment,
} from "./state";

type Pending = "save" | "create" | "close";
type EditDraft = (change: (draft: WorkProposalDraft) => WorkProposalDraft) => void;

/**
 * The items an agent proposed in this thread, above its composer, for the owner to edit, pick and
 * create from. Renders nothing without an open proposal or on a server without proposals.
 */
export function ThreadProposalCard({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const readable = useWorkReadable(threadRef.environmentId);
  const support = useWorkSupport().get(threadRef.environmentId);
  if (!readable || support?.features.has("proposals") !== true) return null;
  return <ThreadProposal threadRef={threadRef} />;
}

function ThreadProposal({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const query = useEnvironmentQuery(
    workEnvironment.proposal({ environmentId, input: { threadId } }),
  );
  // The proposal a create from this card was sent for: once it made every item the server closes
  // the proposal, and the card stays to show the keys until the owner closes it.
  const [finished, setFinished] = useState<WorkProposalId | null>(null);
  const shown = workProposalShown(query.data?.proposal ?? null, finished);
  if (shown === null) return null;
  return (
    <ProposalCard
      key={shown.id}
      threadRef={threadRef}
      proposal={shown}
      onCreating={setFinished}
      onDismiss={() => setFinished(null)}
    />
  );
}

function ProposalCard({
  threadRef,
  proposal,
  onCreating,
  onDismiss,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly proposal: WorkProposal;
  readonly onCreating: (id: WorkProposalId) => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { environmentId } = threadRef;
  const saveProposal = useAtomCommand(workCommands.saveProposal);
  const createItems = useAtomCommand(workCommands.createProposalItems);
  const closeProposal = useAtomCommand(workCommands.closeProposal);
  const canSave = useWorkWritable(environmentId, workCommands.saveProposal, "proposals");
  const canCreate = useWorkWritable(environmentId, workCommands.createProposalItems, "proposals");
  const canClose = useWorkWritable(environmentId, workCommands.closeProposal, "proposals");
  const sources = useEnvironmentQuery(
    workEnvironment.sources({ environmentId, input: { includeDisconnected: true } }),
  ).data?.sources;
  const source = sources?.find((each) => each.sourceId === proposal.sourceId);

  // The proposal last seen and the draft following it, as Factory's plan gate keeps them.
  const [held, setHeld] = useState(() => ({
    followed: proposal,
    draft: workProposalDraft(proposal),
  }));
  const [folded, setFolded] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingClose, setConfirmingClose] = useState(false);
  if (proposal !== held.followed) {
    setHeld({
      followed: proposal,
      draft: followWorkProposal(held.draft, proposal) ?? workProposalDraft(proposal),
    });
  }

  const draft = held.draft;
  const state = workProposalDraftState(draft);
  const save = workProposalSave(draft, messages);
  const rows = workProposalRows(draft);
  const allCreated = workProposalAllCreated(draft.base);
  const toCreate = workProposalToCreate(draft);
  const editable = canSave && pending === null && proposal.state === "open";
  const showsTypes = workProposalShowsTypes(source?.kind, proposal);
  const edit: EditDraft = (change) =>
    setHeld((current) => ({ ...current, draft: change(current.draft) }));
  const settle = (value: Parameters<typeof settleWorkProposalWrite>[1]) =>
    setHeld((current) => ({
      ...current,
      draft: settleWorkProposalWrite(current.draft, value) ?? current.draft,
    }));

  const submit = async () => {
    if (save._tag !== "Save") return;
    setPending("save");
    setError(null);
    const outcome = workWriteOutcome(await saveProposal({ environmentId, input: save.input }));
    setPending(null);
    if (outcome._tag === "success") settle(outcome.value);
    else if (outcome._tag !== "candidates") setError(outcome.message);
  };
  const create = async () => {
    if (!workProposalCreateReady(draft)) return;
    onCreating(proposal.id);
    setPending("create");
    setError(null);
    const outcome = workWriteOutcome(
      await createItems({
        environmentId,
        input: { proposalId: draft.base.id, expectedRevision: draft.base.revision },
      }),
    );
    setPending(null);
    if (outcome._tag === "success") settle(outcome.value);
    else if (outcome._tag !== "candidates") setError(outcome.message);
  };
  const close = async () => {
    setConfirmingClose(false);
    if (proposal.state === "closed") return onDismiss();
    setPending("close");
    setError(null);
    const outcome = workWriteOutcome(
      await closeProposal({ environmentId, input: { proposalId: proposal.id } }),
    );
    setPending(null);
    if (outcome._tag === "success") onDismiss();
    else if (outcome._tag !== "candidates") setError(outcome.message);
  };
  const askClose = () => {
    if (workProposalCloseNeedsConfirm(proposal)) setConfirmingClose(true);
    else void close();
  };
  const askForChanges = () => {
    const store = useComposerDraftStore.getState();
    const existing = store.getComposerDraft(threadRef)?.prompt ?? "";
    store.setPrompt(threadRef, mergeComposerText(existing, workProposalChangeRequest(draft)));
  };
  const openItem = (ref: WorkItemRef) =>
    void navigate(workItemLinkTarget({ environmentId, projectId: proposal.projectId, ref }));

  const heading = workProposalHeading(rows.length, messages);
  return (
    <section
      className="space-y-2 border-border/60 border-b px-3 py-2 text-sm"
      aria-label={gt`Proposed items`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-expanded={!folded}
          aria-label={folded ? gt`Show proposed items` : gt`Fold proposed items`}
          onClick={() => setFolded(!folded)}
        >
          {folded ? <ChevronRightIcon /> : <ChevronDownIcon />}
        </Button>
        <h3 className="shrink-0 font-medium">{heading}</h3>
        {proposal.parent !== undefined ? (
          <span className="shrink-0 font-mono text-muted-foreground text-xs">
            {proposal.parent}
          </span>
        ) : null}
        {source !== undefined ? (
          <span className="min-w-0 truncate text-muted-foreground text-xs">{source.label}</span>
        ) : null}
      </div>
      {folded ? null : (
        <>
          {proposal.note !== undefined ? (
            <p className="whitespace-pre-wrap break-words text-muted-foreground text-xs">
              {proposal.note}
            </p>
          ) : null}
          {state === "changed" && canSave ? (
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertDescription>
                <T>
                  The proposed items changed while you were editing them. Keep your edits over the
                  new list, or take the new list as it is.
                </T>
              </AlertDescription>
              <AlertAction>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={pending !== null}
                    onClick={() => edit(keepWorkProposalEdits)}
                  >
                    <T>Keep my edits</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={pending !== null}
                    onClick={() => edit(takeWorkProposal)}
                  >
                    <T>Take the new list</T>
                  </Button>
                </div>
              </AlertAction>
            </Alert>
          ) : null}
          {error !== null ? (
            <Alert variant="error">
              <CircleAlertIcon />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {allCreated ? (
            <p className="text-muted-foreground text-xs">
              {workProposalCreatedLabel(rows.length, messages)}
            </p>
          ) : null}
          <ol className="max-h-72 space-y-1 overflow-y-auto" aria-label={gt`Proposed items`}>
            {rows.map((row) => (
              <ProposalRow
                key={row.entry.id}
                row={row}
                draft={draft}
                rows={rows}
                environmentId={environmentId}
                open={openRow === row.entry.id}
                onToggle={() => setOpenRow(openRow === row.entry.id ? null : row.entry.id)}
                selectable={canSave}
                editable={editable}
                showsTypes={showsTypes}
                edit={edit}
                openItem={openItem}
              />
            ))}
          </ol>
          {canSave || canCreate || canClose ? (
            <div className="flex flex-wrap items-center gap-2">
              {canCreate && !allCreated ? (
                <Button
                  size="xs"
                  disabled={pending !== null || !workProposalCreateReady(draft)}
                  onClick={() => void create()}
                >
                  {pending === "create"
                    ? gt`Creating…`
                    : workProposalCreateLabel(toCreate, messages)}
                </Button>
              ) : null}
              {canSave && !allCreated ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={pending !== null || state !== "edited" || save._tag !== "Save"}
                  onClick={() => void submit()}
                >
                  {pending === "save" ? gt`Saving…` : gt`Save`}
                </Button>
              ) : null}
              {canSave && !allCreated ? (
                <Button size="xs" variant="ghost" onClick={askForChanges}>
                  <T>Ask for changes</T>
                </Button>
              ) : null}
              {canClose ? (
                <Button size="xs" variant="ghost" disabled={pending !== null} onClick={askClose}>
                  <T>Close</T>
                </Button>
              ) : null}
              {save._tag === "Invalid" ? (
                <span className="text-destructive text-xs">{save.message}</span>
              ) : state !== "unedited" && canCreate && !allCreated ? (
                <span className="text-muted-foreground text-xs">
                  <T>Save your edits to create.</T>
                </span>
              ) : null}
            </div>
          ) : null}
        </>
      )}
      <AlertDialog open={confirmingClose} onOpenChange={setConfirmingClose}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Close the proposed items?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Some selected items have not been created. Closing leaves them uncreated; the agent
                can propose again.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Keep the list</T>
            </AlertDialogClose>
            <Button disabled={pending !== null} onClick={() => void close()}>
              <T>Close</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}

function ProposalRow({
  row,
  draft,
  rows,
  environmentId,
  open,
  onToggle,
  selectable,
  editable,
  showsTypes,
  edit,
  openItem,
}: {
  readonly row: WorkProposalRow;
  readonly draft: WorkProposalDraft;
  readonly rows: ReadonlyArray<WorkProposalRow>;
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly selectable: boolean;
  readonly editable: boolean;
  readonly showsTypes: boolean;
  readonly edit: EditDraft;
  readonly openItem: (ref: WorkItemRef) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { entry, position, state } = row;
  const id = entry.id;
  const created = state._tag === "created" ? state : null;
  const after = workProposalAfterLabel(row.after, messages);
  const choices = workProposalAfterChoices(draft, id);
  const rowEditable = editable && created === null;
  return (
    <li className="rounded-md border border-border/60 bg-background px-2 py-1.5 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        {selectable && created === null ? (
          <Checkbox
            aria-label={gt`Create item ${{ position }}`}
            checked={entry.selected}
            disabled={!editable}
            onCheckedChange={(checked) =>
              edit((current) => selectWorkProposalEntry(current, id, checked === true))
            }
          />
        ) : null}
        <span className="shrink-0 text-muted-foreground tabular-nums">{position}.</span>
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left text-sm"
          aria-expanded={open}
          onClick={onToggle}
        >
          {entry.title}
        </button>
        {entry.type !== undefined ? <Badge variant="outline">{entry.type}</Badge> : null}
        {after !== null ? <span className="shrink-0 text-muted-foreground">{after}</span> : null}
        {created !== null ? (
          <Button size="xs" variant="link" onClick={() => openItem(created.ref)}>
            {created.key}
          </Button>
        ) : null}
      </div>
      {state._tag === "failed" ? <p className="ps-6 text-destructive">{state.message}</p> : null}
      {state._tag === "notTried" ? (
        <p className="ps-6 text-muted-foreground">
          {workProposalNotTriedLabel(state.dependency, messages)}
        </p>
      ) : null}
      {open ? (
        <div className="space-y-2 pt-2">
          {entry.body.trim().length > 0 ? (
            <WorkMarkdown text={entry.body} environmentId={environmentId} />
          ) : null}
          {rowEditable ? (
            <div className="space-y-2">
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
              <label className="block space-y-1">
                <span className="text-muted-foreground">
                  {gt({ context: "a proposed item's body" })`Description`}
                </span>
                <Textarea
                  size="sm"
                  value={entry.body}
                  onChange={(event) => {
                    const body = event.target.value;
                    edit((current) => editWorkProposalEntry(current, id, { body }));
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
                            !entry.after.includes(other.entry.id) &&
                            !choices.includes(other.entry.id)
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
                  aria-label={gt`Move item ${{ position }} up`}
                  disabled={position === 1}
                  onClick={() => edit((current) => moveWorkProposalEntry(current, id, -1))}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Move item ${{ position }} down`}
                  disabled={position === rows.length}
                  onClick={() => edit((current) => moveWorkProposalEntry(current, id, 1))}
                >
                  <ArrowDownIcon />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Remove item ${{ position }}`}
                  disabled={!workProposalRemovable(draft, id)}
                  onClick={() => edit((current) => removeWorkProposalEntry(current, id))}
                >
                  <XIcon />
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
