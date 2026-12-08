import {
  keepWorkProposalEdits,
  mergeComposerText,
  selectWorkProposalEntry,
  takeWorkProposal,
  workItemLinkTarget,
  workProposalAllCreated,
  workProposalChangeRequest,
  workProposalCloseNeedsConfirm,
  workProposalCreatedLabel,
  workProposalCreateLabel,
  workProposalCreateReady,
  workProposalDraftState,
  workProposalHeading,
  workProposalNotTriedLabel,
  type WorkProposalRow,
  workProposalRowLine,
  workProposalRows,
  workProposalSave,
  workProposalShown,
  workProposalToCreate,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type {
  WorkItemRef,
  WorkProposal,
  WorkProposalId,
} from "@t3tools/contracts/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  TriangleAlertIcon,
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
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  dropWorkProposalDraft,
  type EditWorkProposalDraft,
  openWorkProposalItem,
  useShownWorkProposalEntry,
  useWorkProposalDraft,
} from "./proposalDraft";
import {
  useWorkReadable,
  useWorkSupport,
  useWorkWritable,
  workCommands,
  workEnvironment,
} from "./state";

type Pending = "save" | "create" | "close";

/** Up to this many rows the list takes the height it needs; past it the list scrolls. */
const UNSCROLLED_ROWS = 12;
/** A note this long, or on several lines, is cut to one line until the owner asks for more. */
const SHORT_NOTE = 80;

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
      onDismiss={() => {
        dropWorkProposalDraft(environmentId, shown.id);
        setFinished(null);
      }}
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

  const { draft, edit, settle } = useWorkProposalDraft(environmentId, proposal);
  const shownEntry = useShownWorkProposalEntry(threadRef, proposal.id);
  const [folded, setFolded] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingClose, setConfirmingClose] = useState(false);

  const state = workProposalDraftState(draft);
  const save = workProposalSave(draft, messages);
  const rows = workProposalRows(draft);
  const allCreated = workProposalAllCreated(draft.base);
  const toCreate = workProposalToCreate(draft);
  const editable = canSave && pending === null && proposal.state === "open";
  const note = proposal.note;
  const longNote = note !== undefined && (note.includes("\n") || note.length > SHORT_NOTE);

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
          {note !== undefined ? (
            <div className="flex min-w-0 items-start gap-2 text-muted-foreground text-xs">
              <p
                className={
                  noteOpen
                    ? "min-w-0 flex-1 whitespace-pre-wrap break-words"
                    : "min-w-0 flex-1 truncate"
                }
              >
                {note}
              </p>
              {longNote ? (
                <Button
                  size="xs"
                  variant="link"
                  aria-expanded={noteOpen}
                  onClick={() => setNoteOpen(!noteOpen)}
                >
                  {noteOpen ? gt`Less` : gt`More`}
                </Button>
              ) : null}
            </div>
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
          <ol
            className={rows.length > UNSCROLLED_ROWS ? "max-h-84 overflow-y-auto" : undefined}
            aria-label={gt`Proposed items`}
          >
            {rows.map((row) => (
              <ProposalRow
                key={row.entry.id}
                row={row}
                shown={shownEntry === row.entry.id}
                onShow={() => openWorkProposalItem(threadRef, threadRef.threadId, proposal.id, row)}
                selectable={canSave}
                editable={editable}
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
  shown,
  onShow,
  selectable,
  editable,
  edit,
  openItem,
}: {
  readonly row: WorkProposalRow;
  /** Whether the thread's right panel shows this item. */
  readonly shown: boolean;
  readonly onShow: () => void;
  readonly selectable: boolean;
  readonly editable: boolean;
  readonly edit: EditWorkProposalDraft;
  readonly openItem: (ref: WorkItemRef) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { entry, state } = row;
  const line = workProposalRowLine(row, messages);
  const created = state._tag === "created" ? state : null;
  const problem =
    state._tag === "failed"
      ? state.message
      : state._tag === "notTried"
        ? workProposalNotTriedLabel(state.dependency, messages)
        : null;
  return (
    <li
      className={`flex h-7 min-w-0 items-center gap-2 rounded-md px-1.5 text-xs ${shown ? "bg-accent text-accent-foreground" : ""}`}
    >
      {selectable && created === null ? (
        <Checkbox
          aria-label={gt`Create item ${{ position: line.position }}`}
          checked={entry.selected}
          disabled={!editable}
          onCheckedChange={(checked) =>
            edit((current) => selectWorkProposalEntry(current, entry.id, checked === true))
          }
        />
      ) : null}
      <span className="shrink-0 text-muted-foreground tabular-nums">{line.position}.</span>
      <button
        type="button"
        className="min-w-0 flex-1 truncate text-left text-sm"
        aria-current={shown ? "true" : undefined}
        onClick={onShow}
      >
        {line.title}
      </button>
      {problem !== null ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span role="img" aria-label={problem} className="shrink-0 text-destructive">
                <CircleAlertIcon className="size-3.5" />
              </span>
            }
          />
          <TooltipPopup>{problem}</TooltipPopup>
        </Tooltip>
      ) : null}
      {line.type !== null ? <Badge variant="outline">{line.type}</Badge> : null}
      {line.estimate !== null ? (
        <span className="shrink-0 text-muted-foreground">{line.estimate}</span>
      ) : null}
      {line.after !== null ? (
        <span className="shrink-0 text-muted-foreground">{line.after}</span>
      ) : null}
      {created !== null ? (
        <Button size="xs" variant="link" onClick={() => openItem(created.ref)}>
          {created.key}
        </Button>
      ) : null}
    </li>
  );
}
