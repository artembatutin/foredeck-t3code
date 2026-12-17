import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  beginWorkDraft,
  changedSinceLink,
  editWorkDraft,
  linkPrompts,
  mergeComposerText,
  rebaseWorkDraft,
  refreshWork,
  RUN_STATE_LABELS,
  runStateOf,
  runWorkUndo,
  settleWorkDraft,
  type WorkDraft,
  workDraftChanged,
  workDraftConflictReady,
  workDismissUndo,
  workDraftPatch,
  workItemReferenceText,
  workItemSignal,
  workRunStatusLabel,
  workStatusInput,
  workStatusUndo,
  type WorkUndo,
  workUndoMessage,
  WORK_DISMISS_LABEL,
  workBreakdownProposalOf,
  workBreakdownThread,
  workWaitingLink,
  workWaitingLine,
  workWaitingPanel,
  type WorkWriteOutcome,
  workWriteOutcome,
  workSentryFactsText,
  workShownLabels,
  workStartEntry,
  type WorkItemHold,
  type WorkLinkedThreadRow,
  type WorkThreadDeliveryOf,
  workLinkedThreadGroups,
  workSettledThreadsLine,
  workItemKeyLabel,
  type WorkBoardColumn,
  workBoardColumnOf,
  workBoardColumns,
  workBoardTransition,
  workBoardWorkflow,
  workItemPriority,
  workItemStatus,
  workWorkflowQuery,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  isWorkNativeStatus,
  type WorkItemDetail as WorkItemDetailValue,
  type WorkItemPatch,
  type WorkItemRef,
  type WorkItemSummary,
  type WorkNativeStatus,
  type WorkPerson,
  type WorkThreadLink,
  type WorkTransition,
  type WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import {
  EllipsisIcon,
  LinkIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { type ComponentType, type ReactNode, useRef, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { Spinner } from "../../components/ui/spinner";
import { Textarea } from "../../components/ui/textarea";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useAllEnvironmentShellsBootstrapped, useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { buildThreadRouteParams } from "../../threadRoutes";
import { FdCard, FdExternalLinkIcon, FdFold, FdRelativeTime, FdToneBadge } from "../list-rows";
import { FdFailure, FdInlineError, FdSectionLoading } from "../states";
import { LinkThreadDialog } from "./LinkThreadDialog";
import { LinkedThreadMenu, WorkLinkedThreadCard } from "./WorkLinkedThreadCard";
import { workBackToTodoMove } from "./backToTodoMove";
import {
  SOURCE_KIND_LABELS,
  STATUS_LABELS,
  WorkPriorityMark,
  WorkStatusBadge,
  WorkStatusMark,
} from "./shared";
import {
  type StartWorkThreadAction,
  StartWorkThreadDialog,
  type StartWorkThreadTarget,
} from "./StartWorkThreadDialog";
import { useWorkSupport, useWorkWritable, workCommands, workEnvironment } from "./state";
import { withStatusVersionCounts } from "./versionCounts";
import { consumeEditEscape, useEditOpener } from "./editEscape";
import { WorkItemFieldControls, workPriorityLabel, WorkRelationshipEditor } from "./WorkItemFields";
import { WorkLabelPicker } from "./WorkLabelPicker";
import { WorkMarkdown } from "./WorkMarkdown";
import { removeWorkLabel } from "./removeWorkLabel";
import { WorkPanelSection } from "./WorkPanelSection";
import { WorkTimeSection } from "./WorkTimeSection";
import { WorkCommentsSection } from "./WorkCommentsSection";
import { WorkFixVersionsRow } from "./WorkFixVersions";
import { WorkMoveMenuItems, workMoveRows, workMoveTargets } from "./WorkMoveMenu";
import { WorkTransitionChoices, type WorkUndoing } from "./WorkTransitionChoices";
import { useWorkToasts } from "./useWorkToasts";

/**
 * A section another feature adds to the item detail, beside its threads. The route passes it in,
 * so Work never imports the feature. Its `Hold` answers whether the feature holds the item, by
 * calling `children` with that answer, or with null while it has none.
 */
export type WorkItemSection = ComponentType<WorkItemSectionProps> & {
  readonly Hold?: ComponentType<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly item: WorkItemDetailValue;
    readonly children: (hold: WorkItemHold | null) => ReactNode;
  }>;
};

interface WorkItemSectionProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: WorkItemDetailValue;
  /** Opens the item's start dialog, whatever the Start button's own state. */
  readonly onStart: () => void;
  /** Whether a linked thread of the item is open, which holds back Factory's automatic start. */
  readonly openThread: boolean;
  /**
   * Releases the item's held result, answering with `title` and an Undo, as Dismiss does;
   * undefined without the grant.
   */
  readonly onReleaseResult: ((title: string) => void) | undefined;
  /** The menu of a thread linked to the item, for a section that lists it; null for any other. */
  readonly threadMenu: (threadId: ThreadId) => ReactNode;
}

/**
 * What another feature says of a linked thread in place of its run state, which it receives as
 * `children` and renders when it has nothing to say. The route passes it in.
 */
export type WorkThreadSignal = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly children?: ReactNode;
}>;

/**
 * Answers which delivery of the item each linked thread belongs to, by calling `children` with
 * that answer, or with null while it has none. The route passes it in.
 */
export type WorkThreadDeliveries = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: WorkItemDetailValue;
  readonly children: (deliveryOf: WorkThreadDeliveryOf | null) => ReactNode;
}>;

const NO_LABELS: ReadonlyMap<string, number> = new Map();

/**
 * The inline detail of one Work item: everything an owner can do with it. `startAction` joins
 * the start dialog's actions; `threadSignal` wraps each linked thread's run state;
 * `threadDeliveries` groups linked threads by delivery.
 */
export function WorkItemDetail({
  environmentId,
  projectId,
  itemRef,
  itemSection,
  startAction,
  threadSignal,
  threadDeliveries,
  assigneeSuggestions,
  labelSuggestions = NO_LABELS,
  ownedLabels = [],
  onOpenItem,
  onClose,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  itemRef: WorkItemRef;
  itemSection?: WorkItemSection | undefined;
  startAction?: StartWorkThreadAction | undefined;
  threadSignal?: WorkThreadSignal | undefined;
  threadDeliveries?: WorkThreadDeliveries | undefined;
  /** People already assigned on the loaded list, for a source that cannot search people. */
  assigneeSuggestions?: ReadonlyArray<WorkPerson> | undefined;
  /** The labels the source's loaded items carry, with how many carry each. */
  labelSuggestions?: ReadonlyMap<string, number> | undefined;
  /** Labels another feature shows as its own state; not shown as chips, still added by hand. */
  ownedLabels?: ReadonlyArray<string> | undefined;
  /** Opens another item of the panel's source, such as a child; without it children are text. */
  onOpenItem?: ((ref: WorkItemRef) => void) | undefined;
  onClose: () => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    workEnvironment.detail({ environmentId, input: { ref: itemRef } }),
  );
  const requestRefresh = useAtomCommand(workCommands.refresh);
  const refreshQuery = query.refresh;
  // Explicit refresh drops the server's cached copy of this source; the refresh subscription
  // then reads again.
  const fullRefresh = () =>
    void refreshWork({
      requestServerRefresh: () =>
        requestRefresh({ environmentId, input: { sourceId: itemRef.sourceId } }),
      refreshQueries: refreshQuery,
    });
  const item = query.data;
  if (item === null) {
    return (
      <aside className="flex min-h-0 flex-col gap-3 p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            {query.error && !query.isPending ? (
              <FdFailure message={query.error} onRetry={query.refresh} />
            ) : (
              <FdSectionLoading label={gt`Loading the item…`} className="h-40" />
            )}
          </div>
          <Button size="icon-sm" variant="ghost" aria-label={gt`Close item`} onClick={onClose}>
            <XIcon />
          </Button>
        </div>
      </aside>
    );
  }
  const loaded = (hold: WorkItemHold | null) => (
    <LoadedWorkItem
      environmentId={environmentId}
      projectId={projectId}
      item={item}
      hold={hold}
      itemSection={itemSection}
      startAction={startAction}
      threadSignal={threadSignal}
      threadDeliveries={threadDeliveries}
      assigneeSuggestions={assigneeSuggestions}
      labelSuggestions={labelSuggestions}
      ownedLabels={ownedLabels}
      onOpenItem={onOpenItem}
      refreshing={query.isPending}
      onRefresh={query.refresh}
      onFullRefresh={fullRefresh}
      onClose={onClose}
    />
  );
  const Hold = itemSection?.Hold;
  return Hold ? (
    <Hold environmentId={environmentId} projectId={projectId} item={item}>
      {loaded}
    </Hold>
  ) : (
    loaded(null)
  );
}

function LoadedWorkItem({
  environmentId,
  projectId,
  item,
  hold,
  itemSection: ItemSection,
  startAction,
  threadSignal: ThreadSignal,
  threadDeliveries: ThreadDeliveries,
  assigneeSuggestions,
  labelSuggestions,
  ownedLabels,
  onOpenItem,
  refreshing,
  onRefresh,
  onFullRefresh,
  onClose,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  item: WorkItemDetailValue;
  /** What the item section's feature says of the item; while it holds it, threads offer nothing. */
  hold: WorkItemHold | null;
  itemSection: WorkItemSection | undefined;
  startAction: StartWorkThreadAction | undefined;
  threadSignal: WorkThreadSignal | undefined;
  threadDeliveries: WorkThreadDeliveries | undefined;
  assigneeSuggestions: ReadonlyArray<WorkPerson> | undefined;
  labelSuggestions: ReadonlyMap<string, number>;
  ownedLabels: ReadonlyArray<string>;
  onOpenItem: ((ref: WorkItemRef) => void) | undefined;
  refreshing: boolean;
  onRefresh: () => void;
  onFullRefresh: () => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const toasts = useWorkToasts();
  const navigate = useNavigate();
  const newThread = useNewThreadHandler();
  const shells = useThreadShells();
  const shellsKnown = useAllEnvironmentShellsBootstrapped();
  const updateItem = useAtomCommand(workCommands.updateItem);
  const setStatus = useAtomCommand(workCommands.setStatus);
  const setLink = useAtomCommand(workCommands.setLink);
  const dismissResult = useAtomCommand(workCommands.dismissResult);
  const restoreResult = useAtomCommand(workCommands.restoreResult);
  const readDetail = useAtomQueryRunner(workEnvironment.detail, {
    refresh: true,
    reportFailure: false,
  });
  const canDismiss = useWorkWritable(environmentId, workCommands.dismissResult, "items.write");
  const canWrite = useWorkWritable(environmentId, workCommands.updateItem, "items.write");
  const canLink = useWorkWritable(environmentId, workCommands.setLink, "links");
  const canStart = useWorkWritable(environmentId, workCommands.startThread, "threads.start");
  // Each draft keeps the revision it was started from; refreshes below never touch it.
  const [titleDraft, setTitleDraft] = useState<WorkDraft | null>(null);
  const [bodyDraft, setBodyDraft] = useState<WorkDraft | null>(null);
  const [relationshipsOpen, setRelationshipsOpen] = useState(false);
  const {
    attach: attachTitleOpener,
    returnFocus: returnToTitleOpener,
    returning: returningToTitleOpener,
  } = useEditOpener();
  const { attach: attachBodyOpener, returnFocus: returnToBodyOpener } = useEditOpener();
  const [error, setError] = useState<string | null>(null);
  // An Undo answered with transitions finishes on the one picked, result and all.
  const [candidates, setCandidates] = useState<{
    readonly list: ReadonlyArray<WorkTransition>;
    readonly undo?: WorkUndoing;
  } | null>(null);
  // SonarQube records why an issue was accepted, so won't do asks for it first.
  const [acceptReason, setAcceptReason] = useState<string | null>(null);
  // The status button stays mounted while the reason box shows, so Escape focuses it directly.
  const statusTrigger = useRef<HTMLButtonElement>(null);
  // The status being written, shown on the status button until the write returns.
  const [pendingStatus, setPendingStatus] = useState<string | null>(null);
  const [startTarget, setStartTarget] = useState<StartWorkThreadTarget | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);

  // The page keys this component by item, so drafts never carry over to another item.

  const shellById = new Map(
    shells
      .filter((shell) => shell.environmentId === environmentId)
      .map((shell) => [shell.id, shell] as const),
  );
  const openLink = item.links.find((link) => {
    const state = runStateOf(shellById.get(link.threadId));
    return state === "working" || state === "needs-input" || state === "idle";
  });
  const writable = canWrite && item.invalid === null;
  const statusOptions: ReadonlyArray<WorkNativeStatus> = item.capabilities.statuses;
  // The source's workflow as the board's columns: the status menu offers what a card's Move to does.
  const sourceId = item.ref.sourceId;
  const support = useWorkSupport();
  const workflowSupported = workWorkflowQuery(support.get(environmentId), sourceId) !== undefined;
  const workflow = useAtomValue(
    workEnvironment.workflows({
      environmentId,
      sourceIds: [sourceId],
      supported: workflowSupported,
    }),
  );
  const priorities = workflow.priorities.get(sourceId) ?? null;
  // The source's own statuses in its order, which every status mark here is chosen from.
  const statuses = workBoardWorkflow(item, workflow.statuses.get(sourceId) ?? null);
  const columns = workBoardColumns([{ sourceId, statuses }], {
    workStatusColumns: !workflowSupported,
  });
  const columnName = (column: WorkBoardColumn) =>
    column.own ? messages(STATUS_LABELS[column.status]) : column.name;
  const statusMove = workMoveTargets(
    columns,
    sourceId,
    workBoardColumnOf(columns, item),
    item.capabilities.transitions ? item.transitions : null,
    columnName,
    statuses,
  );
  const shellOf = (threadId: ThreadId) => shellById.get(threadId);
  const signal = workItemSignal(item, shellsKnown ? item.links : null, shellOf);
  const waitingLink = workWaitingLink(signal, item.links, shellOf);
  const breakdownThread = workBreakdownThread(signal, waitingLink, item);
  const breakdownProposals = useAtomValue(
    workEnvironment.breakdownProposals({
      environmentId,
      threadIds: breakdownThread === null ? [] : [breakdownThread],
    }),
  );
  const waiting = workWaitingPanel({
    signal,
    link: waitingLink,
    item,
    writable,
    statuses: statusOptions,
    breakdownProposal: workBreakdownProposalOf(breakdownProposals, breakdownThread),
  });
  const waitingThreadId = waiting?.threadId ?? null;
  const entry = workStartEntry({
    canStart,
    openThreadId: openLink?.threadId ?? null,
    markDone: waiting?.markDone === true,
    closed: item.status === "done" || item.status === "cancelled",
    hold,
  });
  const continueThreadId = entry.continueThreadId;
  const held = hold?.held === true;
  // One identity: the item section reports it to the command palette.
  const openStart = useStableCallback(() =>
    setStartTarget({ environmentId, projectId, item, openThreadId: openLink?.threadId ?? null }),
  );
  const can = (field: WorkItemDetailValue["capabilities"]["fields"][number]) =>
    writable && item.capabilities.fields.includes(field);

  /** Shows a write's outcome inline; a stale write reloads the item so the owner sees why. */
  const report = <A,>(outcome: WorkWriteOutcome<A>): WorkWriteOutcome<A> => {
    switch (outcome._tag) {
      case "success":
        setError(null);
        break;
      case "stale":
        setError(
          gt`${{ key: item.key }} changed since it was loaded. It has been reloaded; try again.`,
        );
        onRefresh();
        break;
      case "candidates":
        setError(null);
        break;
      case "failed":
        setError(outcome.message);
        break;
    }
    return outcome;
  };

  const update = async (patch: Omit<WorkItemPatch, "ref">) =>
    report(
      workWriteOutcome(await updateItem({ environmentId, input: { ref: item.ref, ...patch } })),
    );

  const runUndo = async (undo: WorkUndo): Promise<boolean> => {
    const outcome = await runWorkUndo(undo, {
      setStatus: (input) => setStatus({ environmentId, input }),
      restoreResult: (input) => restoreResult({ environmentId, input }),
      loadTransitions: async () => {
        const read = await readDetail({ environmentId, input: { ref: item.ref } });
        return read._tag === "Success"
          ? { _tag: "Success" as const, value: read.value.transitions }
          : read;
      },
    });
    if (outcome._tag === "success") return true;
    if (outcome._tag === "candidates") {
      setCandidates({
        list: outcome.candidates,
        undo: {
          restoreRelease: undo.releaseId,
          ...(undo.statusName === undefined ? {} : { status: undo.statusName }),
          ...(undo.status?.expectedRevision === undefined
            ? {}
            : { expectedRevision: undo.status.expectedRevision }),
        },
      });
      return false;
    }
    const message = workUndoMessage(item.key, outcome, messages);
    if (message !== null) {
      toasts.add({ type: "error", title: gt`Undo not applied`, description: message });
    }
    return false;
  };

  /**
   * Changes status guarded by the revision on screen, then offers an Undo guarded by the
   * revision the change produced, so it cannot overwrite a later change by anyone else.
   */
  const changeStatus = async (
    change:
      | { readonly status: WorkNativeStatus; readonly reason?: string }
      | { readonly transitionId: string },
    title?: (after: WorkItemSummary) => string,
    // An Undo finished on a picked transition keeps the Undo's own revision guard.
    undoing?: WorkUndoing,
  ) => {
    const transition =
      "status" in change
        ? undefined
        : [...item.transitions, ...(candidates?.list ?? [])].find(
            (other) => other.id === change.transitionId,
          );
    const picked = "status" in change ? messages(STATUS_LABELS[change.status]) : transition?.toName;
    setCandidates(null);
    setAcceptReason(null);
    setPendingStatus(picked ?? item.nativeStatus?.name ?? messages(STATUS_LABELS[item.status]));
    const before = item;
    const releaseId = randomUUID();
    const input = workStatusInput(
      { ref: before.ref, revision: undoing?.expectedRevision ?? before.revision },
      change,
      { releaseId, ...(undoing === undefined ? {} : { restoreRelease: undoing.restoreRelease }) },
    );
    const outcome = report(
      workWriteOutcome(
        await withStatusVersionCounts(
          environmentId,
          before,
          "status" in change ? change.status : (transition?.to ?? null),
          () => setStatus({ environmentId, input }),
        ).finally(() => setPendingStatus(null)),
      ),
    );
    // An ambiguous status is answered with its transitions to choose from, not an error.
    if (outcome._tag === "candidates") {
      setCandidates({
        list: outcome.candidates,
        ...(undoing === undefined ? {} : { undo: undoing }),
      });
    }
    if (outcome._tag !== "success") return;
    const undo = workStatusUndo(before, outcome.value, releaseId);
    toasts.add({
      type: "success",
      title:
        title?.(outcome.value) ??
        `${item.key}: ${outcome.value.nativeStatus?.name ?? messages(STATUS_LABELS[outcome.value.status])}`,
      ...(undo === null
        ? {}
        : {
            undo: {
              label: gt`Undo`,
              undone: gt`Undone. ${{ key: before.key }} is back in ${{ status: before.nativeStatus?.name ?? messages(STATUS_LABELS[before.status]) }}`,
              run: () =>
                withStatusVersionCounts(
                  environmentId,
                  outcome.value,
                  before.status,
                  () => runUndo(undo),
                  (undone) => undone,
                ),
            },
          }),
    });
  };

  /** Moves to a column of the status menu as a card's Move to does, refusing inline where it cannot. */
  const moveTo = (key: string) => {
    const column = columns.find((other) => other.key === key);
    const target = column?.statuses.get(sourceId);
    if (column === undefined || target === undefined) return;
    const kind = SOURCE_KIND_LABELS[item.kind];
    if (!item.capabilities.transitions) {
      if (!isWorkNativeStatus(target.status)) return;
      if (item.kind === "code-quality" && target.status === "cancelled") setAcceptReason("");
      else void changeStatus({ status: target.status });
      return;
    }
    const choice = workBoardTransition(target, item.transitions);
    switch (choice._tag) {
      case "transition":
        return void changeStatus({ transitionId: choice.transition.id });
      case "choose":
        return setCandidates({ list: choice.candidates });
      case "no-transition":
        return setError(
          gt`No ${{ kind }} transition reaches ${{ status: columnName(column) }} from here.`,
        );
      case "needs-fields":
        return setError(
          gt`The ${{ transition: choice.transition.name }} transition needs fields Work cannot fill; use ${{ kind }}.`,
        );
    }
  };

  const saveDraft = async (
    draft: WorkDraft,
    setDraft: (next: (current: WorkDraft | null) => WorkDraft | null) => void,
  ) => {
    if (!workDraftChanged(draft, item)) return setDraft(() => null);
    const outcome = workWriteOutcome(
      await updateItem({ environmentId, input: workDraftPatch(item.ref, draft) }),
    );
    if (outcome._tag === "failed") setError(outcome.message);
    else setError(null);
    if (outcome._tag === "stale") onRefresh();
    setDraft((current) => {
      if (current === null) return null;
      // Text typed while the save was in flight stays, based on the revision just written.
      if (outcome._tag === "success" && current.value !== draft.value) {
        return rebaseWorkDraft(current, outcome.value.revision);
      }
      return settleWorkDraft(current, outcome);
    });
  };

  const changeLabels = (patch: { add: ReadonlyArray<string>; remove: ReadonlyArray<string> }) =>
    update({ labels: patch });

  const removeLabel = (label: string) =>
    removeWorkLabel({
      label,
      title: gt`${{ key: item.key }}: label ${{ label }} removed`,
      undoLabel: gt`Undo`,
      undone: gt`Undone. ${{ key: item.key }} has label ${{ label }} again`,
      changeLabels,
      toasts,
    });

  const openThread = (threadId: ThreadId) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });

  const addToPrompt = async () => {
    const opened = await newThread({ environmentId, projectId });
    if (opened === null) return;
    const store = useComposerDraftStore.getState();
    const existing = store.getComposerDraft(opened.draftId)?.prompt ?? "";
    store.setPrompt(opened.draftId, mergeComposerText(existing, workItemReferenceText(item)));
  };

  /**
   * Opens the thread with what changed added to its draft, for the owner to edit and send.
   * Anything the owner already typed there stays.
   */
  const sendUpdate = (link: WorkThreadLink) => {
    const ref = scopeThreadRef(environmentId, link.threadId);
    const store = useComposerDraftStore.getState();
    const existing = store.getComposerDraft(ref)?.prompt ?? "";
    store.setPrompt(
      ref,
      mergeComposerText(
        existing,
        `${item.key} changed since this thread started. ${workItemReferenceText(item)}`,
      ),
    );
    openThread(link.threadId);
  };

  // An empty relation gets no row until the add button asks for one.
  const parentShown = item.parent !== null || (relationshipsOpen && can("parent"));
  const blockedByShown = item.blockedBy.length > 0 || (relationshipsOpen && can("blockedBy"));
  const canAddRelationship =
    !relationshipsOpen &&
    ((can("parent") && item.parent === null) || (can("blockedBy") && item.blockedBy.length === 0));
  const bodyEditable =
    can("body") && item.bodyFidelity === "exact" && !item.bodyTruncated && bodyDraft === null;
  // With nothing to list, Relationships is only its add button, on the Description's heading row.
  const relationshipsEmpty =
    !parentShown && !blockedByShown && item.children.length === 0 && item.blocking.length === 0;
  const addRelationship = (
    <Button size="xs" variant="ghost" onClick={() => setRelationshipsOpen(true)}>
      <PlusIcon />
      {gt`Add parent or blocker`}
    </Button>
  );

  const relatedChips = (ids: ReadonlyArray<WorkItemRef["itemId"]>) => (
    <WorkRelatedChips item={item} ids={ids} workflow={statuses} onOpenItem={onOpenItem} />
  );
  const parentLink = item.parentSummary ? (
    <WorkParentLink item={item} workflow={statuses} onOpenItem={onOpenItem} />
  ) : (
    relatedChips(item.parent === null ? [] : [item.parent])
  );

  const sentryFacts = workSentryFactsText(item, { firstSeen: true }, messages);
  const backMove = workBackToTodoMove(item);
  const backToTodoLabel =
    backMove === null || backMove._tag === "choose"
      ? gt`Move back…`
      : gt`Move back to ${{ status: backMove._tag === "transition" ? backMove.name : messages(STATUS_LABELS.todo) }}`;
  const backToTodo = () =>
    changeStatus(
      backMove?._tag === "transition"
        ? { transitionId: backMove.transitionId }
        : { status: "todo" },
      (after) =>
        gt`${{ key: item.key }} is back in ${{ status: after.nativeStatus?.name ?? messages(STATUS_LABELS[after.status]) }}`,
    );

  const markDone = () =>
    changeStatus({ status: "done" }, () => gt`${{ key: item.key }} marked done`);

  /** Releases the held result; a section another feature adds does it under its own title. */
  const dismiss = async (title?: string) => {
    const releaseId = randomUUID();
    const outcome = report(
      workWriteOutcome(await dismissResult({ environmentId, input: { ref: item.ref, releaseId } })),
    );
    if (outcome._tag !== "success") return;
    const undo = workDismissUndo(item.ref, releaseId);
    toasts.add({
      type: "success",
      title: title ?? gt`${{ key: item.key }}: result dismissed`,
      undo: {
        label: gt`Undo`,
        undone: gt`Undone. The result of ${{ key: item.key }} is back`,
        run: () => runUndo(undo),
      },
    });
  };
  const releaseResult = (title: string) => void dismiss(title);

  const linkedThreadOf = (threadId: ThreadId) => {
    const unlink = async () => {
      report(
        workWriteOutcome(
          await setLink({ environmentId, input: { ref: item.ref, threadId, action: "unlink" } }),
        ),
      );
    };
    const unlinkable = !(held && hold?.launched(threadId) === true);
    return {
      threadRef: scopeThreadRef(environmentId, threadId),
      title: shellById.get(threadId)?.title ?? threadId,
      onOpen: () => openThread(threadId),
      onUnlink: !unlinkable ? null : canLink ? () => void unlink() : undefined,
    };
  };
  const threadMenu = (threadId: ThreadId) =>
    item.links.some((link) => link.threadId === threadId) ? (
      <LinkedThreadMenu {...linkedThreadOf(threadId)} />
    ) : null;

  const renderLinkRow = ({ link, name }: WorkLinkedThreadRow<(typeof item.links)[number]>) => {
    const shell = shellById.get(link.threadId);
    // The top line already offers the waiting thread's prompts.
    const prompts =
      link.threadId === waitingThreadId
        ? { backToTodo: false, markDone: false }
        : linkPrompts(link, item);
    const runState = messages(RUN_STATE_LABELS[runStateOf(shell)]);
    // A title such as "Review: <item title>" repeats the panel's header, so the row names its role.
    const namedAfterItem =
      shell !== undefined && item.title.trim() !== "" && shell.title.includes(item.title);
    const at = link.run?.at;
    const threadName = gt({ context: "a thread linked to a work item" })`Thread`;
    const line =
      name !== null ? (
        <T>
          <Var>{name}</Var> · <Var>{runState}</Var>
          <Var>
            {at === undefined ? null : (
              <>
                {" "}
                · <FdRelativeTime at={at} />
              </>
            )}
          </Var>
        </T>
      ) : !namedAfterItem ? (
        (shell?.title ?? link.threadId)
      ) : link.run ? (
        <T>
          <Var>{threadName}</Var> · last run{" "}
          <Var>{workRunStatusLabel(link.run.status, messages)}</Var>{" "}
          <Var>
            <FdRelativeTime at={link.run.at} />
          </Var>
        </T>
      ) : (
        threadName
      );
    const runStateBadge = <FdToneBadge tone="neutral">{runState}</FdToneBadge>;
    return (
      <WorkLinkedThreadCard
        key={link.threadId}
        {...linkedThreadOf(link.threadId)}
        line={
          <>
            <button
              type="button"
              className="min-h-6 min-w-0 flex-1 truncate rounded-sm text-left text-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => openThread(link.threadId)}
            >
              {line}
            </button>
            {/* A delivery's own status shows once, at the Factory heading. */}
            {name !== null ? null : ThreadSignal ? (
              <ThreadSignal environmentId={environmentId} threadId={link.threadId}>
                {runStateBadge}
              </ThreadSignal>
            ) : (
              runStateBadge
            )}
          </>
        }
      >
        {link.run && name === null && !namedAfterItem ? (
          <p className="text-muted-foreground text-xs">
            <T>
              Last run <Var>{workRunStatusLabel(link.run.status, messages)}</Var>{" "}
              <Var>
                <FdRelativeTime at={link.run.at} />
              </Var>
            </T>
          </p>
        ) : null}
        {changedSinceLink(link, item) ? (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">
              <T>Requirements changed since the thread started.</T>
            </span>
            <Button size="xs" variant="outline" onClick={() => sendUpdate(link)}>
              <T>Send update to thread</T>
            </Button>
          </div>
        ) : null}
        {prompts.backToTodo && writable && backMove !== null ? (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">
              <T>The run stopped.</T>
            </span>
            <Button size="xs" variant="outline" onClick={() => void backToTodo()}>
              {backToTodoLabel}
            </Button>
          </div>
        ) : null}
        {prompts.markDone && writable && statusOptions.includes("done") ? (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">
              <T>The run completed.</T>
            </span>
            <Button size="xs" variant="outline" onClick={() => void markDone()}>
              <T>Mark done</T>
            </Button>
          </div>
        ) : null}
      </WorkLinkedThreadCard>
    );
  };

  const linkedThreads = (deliveryOf: WorkThreadDeliveryOf | null) => {
    // The section above lists its delivery's threads by stage; one whose item changed since it
    // started stays here, where the update is sent.
    const links = item.links.filter(
      (link) => deliveryOf?.(link.threadId)?.listed !== true || changedSinceLink(link, item),
    );
    const elsewhere = links.length < item.links.length;
    const groups = workLinkedThreadGroups(links, deliveryOf);
    const settled = groups.settled;
    const finished = item.status === "done" || item.status === "cancelled";
    const startLabel = gt({
      context: "button that opens the dialog to start work on an item",
    })`Start`;
    // One leading move; the rest, and all of a finished item's, wait in one menu.
    const leading = finished ? null : continueThreadId !== null ? "continue" : "start";
    const more = (
      <Menu>
        <MenuTrigger
          render={<Button size="icon-xs" variant="ghost" aria-label={gt`Thread actions`} />}
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          {continueThreadId !== null && leading !== "continue" ? (
            <MenuItem onClick={() => openThread(continueThreadId)}>
              <MessageSquareIcon />
              <T context="continue the open thread">Continue</T>
            </MenuItem>
          ) : null}
          {leading !== "start" ? (
            <MenuItem disabled={!entry.start} onClick={openStart}>
              <PlayIcon />
              {startLabel}
            </MenuItem>
          ) : null}
          <MenuItem onClick={() => void addToPrompt()}>
            <MessageSquarePlusIcon />
            <T>Add to prompt</T>
          </MenuItem>
          <MenuItem disabled={!canLink} onClick={() => setLinkOpen(true)}>
            <LinkIcon />
            <T>Link to a thread</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    );
    const actions = held ? undefined : (
      <>
        {leading === "continue" && continueThreadId !== null ? (
          <Button
            size="xs"
            variant={entry.primary === "continue" ? "default" : "outline"}
            onClick={() => openThread(continueThreadId)}
          >
            <MessageSquareIcon />
            <T context="continue the open thread">Continue</T>
          </Button>
        ) : null}
        {leading === "start" ? (
          <Button
            size="xs"
            variant={entry.primary === "start" ? "default" : "outline"}
            disabled={!entry.start}
            onClick={openStart}
          >
            <PlayIcon />
            {startLabel}
          </Button>
        ) : null}
        {more}
      </>
    );
    const settledFold =
      settled === null ? null : (
        <FdFold
          className="min-w-0 flex-1"
          summary={<span className="truncate">{workSettledThreadsLine(settled, messages)}</span>}
        >
          <div className="space-y-2 pt-2">{settled.rows.map(renderLinkRow)}</div>
        </FdFold>
      );
    // Factory's section, just above, says how the delivery ended; its threads tuck under it.
    if (
      finished &&
      settled !== null &&
      settled.ended !== null &&
      groups.shown.length === 0 &&
      groups.earlier.length === 0
    ) {
      return (
        <section aria-label={gt`Threads`} className="-mt-2 flex items-start gap-2">
          {settledFold}
          {actions}
        </section>
      );
    }
    if (elsewhere && links.length === 0 && actions === undefined) return null;
    const title = elsewhere ? gt`Other threads` : gt`Threads`;
    return (
      <WorkPanelSection title={title} label={title} actions={actions}>
        {item.links.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            <T>None yet.</T>
          </p>
        ) : null}
        {settledFold}
        {groups.shown.map(renderLinkRow)}
        {groups.earlier.length > 0 ? (
          <FdFold summary={gt`Earlier deliveries (${{ count: groups.earlier.length }})`}>
            <div className="space-y-2 pt-2">{groups.earlier.map(renderLinkRow)}</div>
          </FdFold>
        ) : null}
      </WorkPanelSection>
    );
  };

  return (
    <aside
      className="flex min-h-0 flex-col overflow-y-auto"
      aria-label={gt`${{ key: item.key }} details`}
    >
      <div className="flex min-w-0 flex-col gap-4 p-4 wrap-anywhere [&>section]:border-t [&>section]:pt-4">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-muted-foreground text-xs">{workItemKeyLabel(item)}</p>
            {sentryFacts ? <p className="text-muted-foreground text-xs">{sentryFacts}</p> : null}
            {titleDraft !== null ? (
              <>
                <Input
                  aria-label={gt({ context: "work item title field" })`Title`}
                  value={titleDraft.value}
                  autoFocus
                  onChange={(event) =>
                    setTitleDraft((current) =>
                      current === null ? null : editWorkDraft(current, event.target.value),
                    )
                  }
                  onBlur={() => {
                    // A conflicting draft waits for the owner's choice instead of saving again.
                    // Escape dropped the draft; the blur its removal may fire must not save it.
                    if (titleDraft.conflict === null && !returningToTitleOpener()) {
                      void saveDraft(titleDraft, setTitleDraft);
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && titleDraft.conflict === null) {
                      void saveDraft(titleDraft, setTitleDraft);
                    }
                    if (consumeEditEscape(event)) {
                      returnToTitleOpener();
                      setTitleDraft(null);
                    }
                  }}
                />
                {titleDraft.conflict !== null ? (
                  <DraftConflict
                    draft={titleDraft}
                    item={item}
                    current={titleDraft.conflict.current?.title ?? item.title}
                    onReapply={(revision) =>
                      setTitleDraft((current) =>
                        current === null ? null : rebaseWorkDraft(current, revision),
                      )
                    }
                    onDiscard={() => setTitleDraft(null)}
                  />
                ) : null}
              </>
            ) : (
              <div className="flex items-start gap-1">
                <h2
                  className="min-w-0 font-medium text-base"
                  onDoubleClick={() =>
                    can("title") ? setTitleDraft(beginWorkDraft("title", item)) : undefined
                  }
                >
                  {item.title}
                </h2>
                {can("title") ? (
                  <Button
                    ref={attachTitleOpener}
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Edit title`}
                    onClick={() => setTitleDraft(beginWorkDraft("title", item))}
                  >
                    <PencilIcon />
                  </Button>
                ) : null}
              </div>
            )}
          </div>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Refresh item`}
            disabled={refreshing}
            onClick={onFullRefresh}
          >
            <RefreshCwIcon />
          </Button>
          {item.url ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Open in ${{ source: SOURCE_KIND_LABELS[item.kind] }}`}
              render={<a href={item.url} target="_blank" rel="noreferrer" />}
            >
              <FdExternalLinkIcon />
            </Button>
          ) : null}
          <Button size="icon-sm" variant="ghost" aria-label={gt`Close item`} onClick={onClose}>
            <XIcon />
          </Button>
        </div>

        <div
          className="flex flex-wrap items-center gap-2"
          role="group"
          aria-label={gt`Work status`}
        >
          <Menu>
            <MenuTrigger
              ref={statusTrigger}
              disabled={
                !writable ||
                pendingStatus !== null ||
                (!workflow.waiting && statusMove.targets.length === 0)
              }
              aria-busy={pendingStatus !== null}
              render={<Button size="sm" variant="outline" />}
            >
              {pendingStatus === null ? (
                <>
                  <WorkStatusMark status={workItemStatus(item)} workflow={statuses} />
                  {item.nativeStatus?.name ?? messages(STATUS_LABELS[item.status])}
                </>
              ) : (
                <>
                  <Spinner size="xs" />
                  <span className="opacity-60">{pendingStatus}</span>
                </>
              )}
            </MenuTrigger>
            <MenuPopup align="start">
              <WorkMoveMenuItems
                current={statusMove.current}
                targets={statusMove.targets}
                rows={workMoveRows(statusMove)}
                loading={workflow.waiting}
                onMove={moveTo}
              />
            </MenuPopup>
          </Menu>
          {acceptReason !== null ? (
            <form
              className="flex min-w-64 flex-1 items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (acceptReason.trim().length === 0) return;
                void changeStatus({ status: "cancelled", reason: acceptReason.trim() });
              }}
            >
              <Input
                size="sm"
                autoFocus
                aria-label={gt`Reason for accepting these issues`}
                placeholder={gt`Reason, recorded on SonarQube`}
                value={acceptReason}
                onChange={(event) => setAcceptReason(event.target.value)}
                onKeyDown={(event) => {
                  if (!consumeEditEscape(event)) return;
                  setAcceptReason(null);
                  statusTrigger.current?.focus();
                }}
              />
              <Button size="xs" type="submit" disabled={acceptReason.trim().length === 0}>
                <T context="accept SonarQube issues as won't fix">Accept</T>
              </Button>
              <Button size="xs" variant="outline" onClick={() => setAcceptReason(null)}>
                <T>Cancel</T>
              </Button>
            </form>
          ) : null}
          {item.blocked ? (
            <Badge variant="warning">
              <T context="work item is blocked by another item">Blocked</T>
            </Badge>
          ) : null}
          {item.priority && !can("priority") ? (
            <Badge variant="outline">
              <WorkPriorityMark
                priority={workItemPriority(item)}
                scheme={priorities}
                className="size-3"
              />
              {workPriorityLabel(workItemPriority(item), messages)}
            </Badge>
          ) : null}
          {item.assignee && !can("assignee") ? (
            <Badge variant="secondary">{item.assignee.label}</Badge>
          ) : null}
          <WorkItemFieldControls
            environmentId={environmentId}
            item={item}
            can={can}
            update={update}
            assigneeSuggestions={assigneeSuggestions}
            priorities={priorities}
          />
          {workShownLabels(item.labels, ownedLabels).map((label) =>
            can("labels") ? (
              <Badge
                key={label}
                variant="secondary"
                size="control"
                render={
                  <button
                    type="button"
                    aria-label={gt`Remove ${{ label }}`}
                    onClick={() => void removeLabel(label)}
                  />
                }
              >
                {label}
                <XIcon aria-hidden />
              </Badge>
            ) : (
              <Badge key={label} variant="secondary">
                {label}
              </Badge>
            ),
          )}
          {can("labels") ? (
            <WorkLabelPicker
              carried={labelSuggestions}
              applied={item.labels}
              canCreate
              onAdd={(labels) => void changeLabels({ add: labels, remove: [] })}
              onRemove={(label) => void removeLabel(label)}
            />
          ) : null}
        </div>

        {waiting !== null ? (
          <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
            <span className="text-warning-foreground">{workWaitingLine(waiting, messages)}</span>
            {waitingThreadId !== null ? (
              <Button size="xs" variant="outline" onClick={() => openThread(waitingThreadId)}>
                <T>Open thread</T>
              </Button>
            ) : null}
            {waiting.start && entry.start ? (
              <Button size="xs" onClick={openStart}>
                {gt({ context: "button that opens the dialog to start work on an item" })`Start`}
              </Button>
            ) : null}
            {waiting.markDone ? (
              <Button size="xs" onClick={() => void markDone()}>
                <T>Mark done</T>
              </Button>
            ) : null}
            {waiting.backToTodo && backMove !== null ? (
              <Button size="xs" variant="outline" onClick={() => void backToTodo()}>
                {backToTodoLabel}
              </Button>
            ) : null}
            {waiting.dismiss && canDismiss ? (
              <Button size="xs" variant="ghost" onClick={() => void dismiss()}>
                {messages(WORK_DISMISS_LABEL)}
              </Button>
            ) : null}
            {item.held?.statusMoveSkipped !== undefined ? (
              <span className="basis-full text-muted-foreground text-xs">
                {gt`Not moved in Jira: ${{ reason: item.held.statusMoveSkipped }}`}
              </span>
            ) : null}
            {item.held?.markDoneFailed !== undefined ? (
              <span className="basis-full text-warning-foreground text-xs">
                {gt`Merged, but could not be marked done: ${{ reason: item.held.markDoneFailed }}`}
              </span>
            ) : null}
          </div>
        ) : null}

        {item.invalid ? (
          <p className="text-warning-foreground text-sm">
            <T>
              Read-only: <Var>{item.invalid.message}</Var>
            </T>
          </p>
        ) : null}

        {item.capabilities.fields.includes("fixVersions") ? (
          <WorkFixVersionsRow
            environmentId={environmentId}
            item={item}
            writable={writable}
            update={update}
          />
        ) : null}

        {candidates !== null ? (
          <WorkTransitionChoices
            candidates={candidates.list}
            status={candidates.undo?.status}
            onPick={(candidate) =>
              void changeStatus({ transitionId: candidate.id }, undefined, candidates.undo)
            }
          />
        ) : null}

        {error ? <FdInlineError>{error}</FdInlineError> : null}

        {ItemSection ? (
          <ItemSection
            environmentId={environmentId}
            projectId={projectId}
            item={item}
            onStart={openStart}
            openThread={openLink !== undefined}
            onReleaseResult={canDismiss && writable ? releaseResult : undefined}
            threadMenu={threadMenu}
          />
        ) : null}

        {item.links.length > 0 && ThreadDeliveries ? (
          <ThreadDeliveries environmentId={environmentId} projectId={projectId} item={item}>
            {linkedThreads}
          </ThreadDeliveries>
        ) : (
          linkedThreads(null)
        )}

        <WorkPanelSection
          title={<T context="work item description field">Description</T>}
          label={gt({ context: "work item description field" })`Description`}
          actions={
            bodyEditable || (relationshipsEmpty && canAddRelationship) ? (
              <>
                {relationshipsEmpty && canAddRelationship ? addRelationship : null}
                {bodyEditable ? (
                  <Button
                    ref={attachBodyOpener}
                    size="xs"
                    variant="ghost"
                    onClick={() => setBodyDraft(beginWorkDraft("body", item))}
                  >
                    <T context="verb">Edit</T>
                  </Button>
                ) : null}
              </>
            ) : undefined
          }
        >
          {item.bodyFidelity === "lossy" ? (
            <p className="text-muted-foreground text-xs">
              {item.kind === "jira" ? (
                <T>Some content could not be shown here; edit the description in Jira.</T>
              ) : (
                <T>Some content could not be shown here; edit the description in the source.</T>
              )}
            </p>
          ) : null}
          {bodyDraft !== null ? (
            <div className="space-y-2">
              <Textarea
                aria-label={gt({ context: "work item description field" })`Description`}
                value={bodyDraft.value}
                onChange={(event) =>
                  setBodyDraft((current) =>
                    current === null ? null : editWorkDraft(current, event.target.value),
                  )
                }
                onKeyDown={(event) => {
                  // Unsaved text stays: Escape only leaves a description that was not changed.
                  if (consumeEditEscape(event) && !workDraftChanged(bodyDraft, item)) {
                    returnToBodyOpener();
                    setBodyDraft(null);
                  }
                }}
              />
              {bodyDraft.conflict !== null ? (
                <DraftConflict
                  draft={bodyDraft}
                  item={item}
                  current={item.body}
                  onReapply={(revision) =>
                    setBodyDraft((current) =>
                      current === null ? null : rebaseWorkDraft(current, revision),
                    )
                  }
                  onDiscard={() => setBodyDraft(null)}
                />
              ) : null}
              <div className="flex gap-2">
                <Button
                  size="xs"
                  disabled={bodyDraft.conflict !== null}
                  onClick={() => void saveDraft(bodyDraft, setBodyDraft)}
                >
                  <T context="verb">Save</T>
                </Button>
                <Button size="xs" variant="outline" onClick={() => setBodyDraft(null)}>
                  <T>Cancel</T>
                </Button>
              </div>
            </div>
          ) : item.body.trim().length === 0 ? (
            <p className="text-sm">{gt`No description.`}</p>
          ) : (
            <WorkMarkdown text={item.body} environmentId={environmentId} fold />
          )}
        </WorkPanelSection>

        {relationshipsEmpty ? null : (
          <WorkPanelSection
            className="space-y-1 text-sm"
            title={<T>Relationships</T>}
            label={gt`Relationships`}
            actions={canAddRelationship ? addRelationship : undefined}
          >
            {!parentShown ? null : can("parent") ? (
              <WorkRelationshipEditor
                item={item}
                field="parent"
                update={update}
                display={item.parent === null ? undefined : parentLink}
              />
            ) : (
              <WorkRelationRow label={gt({ context: "parent work item field" })`Parent`}>
                {parentLink}
              </WorkRelationRow>
            )}
            {!blockedByShown ? null : can("blockedBy") ? (
              <WorkRelationshipEditor
                item={item}
                field="blockedBy"
                update={update}
                display={item.blockedBy.length === 0 ? undefined : relatedChips(item.blockedBy)}
              />
            ) : (
              <WorkRelationRow label={gt({ context: "work items blocking this one" })`Blocked by`}>
                {relatedChips(item.blockedBy)}
              </WorkRelationRow>
            )}
            {item.blocking.length > 0 ? (
              <WorkRelationRow label={gt({ context: "work items this one blocks" })`Blocking`}>
                {relatedChips(item.blocking)}
              </WorkRelationRow>
            ) : null}
            {item.children.map((child) => (
              <p key={child.itemId}>
                {onOpenItem ? (
                  <button
                    type="button"
                    className="rounded-sm text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={() =>
                      onOpenItem({ sourceId: item.ref.sourceId, itemId: child.itemId })
                    }
                  >
                    {child.key} {child.title}
                  </button>
                ) : (
                  <>
                    {child.key} {child.title}
                  </>
                )}{" "}
                <WorkStatusBadge status={child.status} />
              </p>
            ))}
          </WorkPanelSection>
        )}

        {item.time === undefined ? null : (
          <WorkTimeSection
            environmentId={environmentId}
            itemKey={item.key}
            itemRef={item.ref}
            time={item.time}
          />
        )}

        <WorkCommentsSection environmentId={environmentId} item={item} />
      </div>
      <StartWorkThreadDialog
        target={startTarget}
        action={startAction}
        onOpenChange={(open) => (open ? undefined : setStartTarget(null))}
      />
      <LinkThreadDialog
        open={linkOpen}
        environmentId={environmentId}
        projectId={projectId}
        itemRef={item.ref}
        linkedThreadIds={item.links.map((link) => link.threadId)}
        onOpenChange={setLinkOpen}
      />
    </aside>
  );
}

/**
 * A save that came back stale: the owner sees the current version beside their edit and decides.
 * The draft stays editable throughout. Reapplying is offered once the item shown is newer than the
 * draft's base, so the owner overwrites exactly the version on screen.
 */
export function DraftConflict({
  draft,
  item,
  current,
  onReapply,
  onDiscard,
}: {
  draft: WorkDraft;
  item: Pick<WorkItemSummary, "revision" | "key">;
  current: string;
  onReapply: (revision: string) => void;
  onDiscard: () => void;
}) {
  const gt = useGT();
  const loaded = workDraftConflictReady(draft, item.revision);
  return (
    <FdCard className="text-xs" role="alert">
      <p className="font-medium">
        <T>
          <Var>{item.key}</Var> changed while you were editing.
        </T>
      </p>
      {loaded ? (
        <>
          <p className="text-muted-foreground">
            <T>Current version:</T>
          </p>
          <p className="max-h-40 overflow-y-auto whitespace-pre-wrap">
            {current.trim().length === 0 ? gt`(empty)` : current}
          </p>
        </>
      ) : (
        <p className="text-muted-foreground">
          <T>Loading the current version…</T>
        </p>
      )}
      <p className="text-muted-foreground">
        <T>Your edit is kept above; keep editing or choose:</T>
      </p>
      <div className="flex gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={!loaded}
          onClick={() => onReapply(item.revision)}
        >
          <T>Reapply my edit</T>
        </Button>
        <Button size="xs" variant="ghost" onClick={onDiscard}>
          <T>Discard my edit</T>
        </Button>
      </div>
    </FdCard>
  );
}

function WorkRelationRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="w-20 shrink-0 text-muted-foreground text-xs">{label}</span>
      {children}
    </div>
  );
}

/**
 * Related items by key, each with its status where the read gave one, opening in Work on click.
 * The keys are of the item's own source, as `blockedBy` and `blocking` name them.
 */
function WorkRelatedChips({
  item,
  ids,
  workflow,
  onOpenItem,
}: {
  item: WorkItemDetailValue;
  ids: ReadonlyArray<WorkItemRef["itemId"]>;
  workflow: ReadonlyArray<WorkWorkflowStatus>;
  onOpenItem: ((ref: WorkItemRef) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const related = new Map((item.related ?? []).map((entry) => [entry.itemId, entry]));
  const chipClass =
    "inline-flex min-w-0 items-center gap-1 rounded-sm border px-1.5 py-0.5 font-mono text-xs";
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      {ids.map((itemId) => {
        const entry = related.get(itemId);
        const key = entry?.key ?? itemId;
        const status =
          entry === undefined
            ? undefined
            : {
                status: entry.status,
                ...(entry.statusName === undefined ? {} : { name: entry.statusName }),
              };
        const statusName =
          entry === undefined
            ? undefined
            : (entry.statusName ?? messages(STATUS_LABELS[entry.status]));
        const content = (
          <>
            {status === undefined ? null : (
              <WorkStatusMark status={status} workflow={workflow} label={statusName} />
            )}
            {key}
          </>
        );
        // The chip's own name carries the status for assistive tech; the mark names it on hover.
        const name =
          statusName === undefined
            ? key
            : gt({ context: "related work item key and its status" })`${{ key }}, ${{
                status: statusName,
              }}`;
        return onOpenItem ? (
          <button
            key={itemId}
            type="button"
            aria-label={name}
            className={`${chipClass} hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}
            onClick={() => onOpenItem({ sourceId: item.ref.sourceId, itemId })}
          >
            {content}
          </button>
        ) : (
          <span key={itemId} className={chipClass}>
            {content}
          </span>
        );
      })}
    </span>
  );
}

/** The parent's key and title: opened in Work when the item's source holds it, else by its URL. */
function WorkParentLink({
  item,
  workflow,
  onOpenItem,
}: {
  item: WorkItemDetailValue;
  workflow: ReadonlyArray<WorkWorkflowStatus>;
  onOpenItem: ((ref: WorkItemRef) => void) | undefined;
}) {
  const messages = useMessages();
  const parent = item.parentSummary;
  if (!parent) return null;
  const text = `${parent.key} ${parent.title}`;
  const linkClass =
    "min-w-0 break-words rounded-sm text-left text-xs hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
  const parentId = item.parent;
  return (
    <span className="flex min-w-0 items-center gap-1">
      <WorkStatusMark
        status={{
          status: parent.status,
          ...(parent.statusName === undefined ? {} : { name: parent.statusName }),
        }}
        workflow={workflow}
        label={parent.statusName ?? messages(STATUS_LABELS[parent.status])}
      />
      {parent.inSource && parentId && onOpenItem ? (
        <button
          type="button"
          className={linkClass}
          onClick={() => onOpenItem({ sourceId: item.ref.sourceId, itemId: parentId })}
        >
          {text}
        </button>
      ) : parent.url ? (
        <a href={parent.url} target="_blank" rel="noreferrer" className={linkClass}>
          {text}
        </a>
      ) : (
        <span className="min-w-0 break-words text-xs">{text}</span>
      )}
    </span>
  );
}
