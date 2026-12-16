import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  currentDelivery,
  FACTORY_OUT_OF_QUEUE_TEXT,
  factoryBlockedAtVerify,
  factoryBlockedByReview,
  factoryBlockedLine,
  factoryCancelOffered,
  type FactoryChangePart,
  factoryDeliveryTook,
  factoryDetailsFold,
  type FactoryDetailsFold,
  type FactoryEvidenceLine,
  factoryExecutionView,
  type FactoryHistoryRow,
  factoryItemHold,
  factoryNoteFolds,
  type FactoryOutcomeTone,
  factoryPullRequestThreadId,
  factoryQueuedAgainText,
  factoryQueueState,
  factoryResumeMoves,
  factoryReviewNotes,
  type FactoryReviewNote,
  factoryStageStrip,
  factoryStatusWord,
  type FactoryThreadTarget,
  factoryVerifyBlockCard,
  factoryWithStageUsage,
} from "@t3tools/client-runtime/fd/factory";
import { type WorkItemHold, workItemLinkTarget } from "@t3tools/client-runtime/fd/work-management";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import type { FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import type { WorkItemDetail, WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { EllipsisIcon, FactoryIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { CommandBlock } from "../../components/CommandBlock";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { Spinner } from "../../components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useDiffPanelStore } from "../../diffPanelStore";
import { cn } from "../../lib/utils";
import { PendingActionsList } from "../approvals";
import {
  CancelDeliveryDialog,
  FdCard,
  FdExternalLinkIcon,
  FdFold,
  FdRelativeTime,
  FdToneBadge,
} from "../list-rows";
import { useClientSettings } from "~/hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useRightPanelStore } from "../../rightPanelStore";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { useProjects, useQuietThreadShell, useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { WorkPanelSection } from "../work-management";
import { confirmFactoryDeliver } from "./confirmNeedsOwner";
import { factoryDeliverable, factoryErrorText, factoryStartRefusalText } from "./deliver";
import { FactoryMergeButton, useFactoryMerge } from "./FactoryMergePullRequest";
import { FactoryPlanGate } from "./FactoryPlanGate";
import { FactoryStageStrip } from "./FactoryStageStrip";
import { FACTORY_OUTCOME_TONE, FactoryStatusBadge } from "./FactoryStatusBadge";
import {
  FactoryQueueBlock,
  type FactoryQueueItem,
  useFactoryQueueHeader,
} from "./FactoryQueueBlock";
import { FactorySettingsLink } from "./FactorySettingsLink";
import {
  useFactoryDeliverState,
  useFactorySetupRefusal,
  useFactoryStart,
  useReportOpenWorkItem,
} from "./hooks";
import {
  type FactoryCancelConfirmation,
  cancelConfirmationTarget,
  factoryItemSection,
  factoryMergeReference,
  type FactoryReviewLine,
} from "./itemSection";
import { factoryItemPlanGate } from "./planGate";
import { factoryEnvironment } from "./state";
import { FdInlineError, FdSectionLoading } from "../states";

export const FACTORY_ITEM_SECTION_TEST_ID = "factory-item-section";

interface FactoryItemSectionProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: FactoryQueueItem &
    Pick<WorkItemSummary, "key"> &
    Partial<Pick<WorkItemSummary, "kind" | "nativeStatus" | "assignee">> &
    Partial<Pick<WorkItemDetail, "links">>;
  /** Opens Work's Start dialog for the item, whose Factory block sets up a refused start. */
  readonly onStart?: (() => void) | undefined;
  /** Whether a linked thread of the item is open, which Factory waits on before it starts it. */
  readonly openThread?: boolean;
  /** Releases the item's held result under this title, with an Undo; undefined without the grant. */
  readonly onReleaseResult?: ((title: string) => void) | undefined;
}

/**
 * The Work item detail's Factory section: the current delivery, its record in a Details fold, and
 * Deliver again once it ended short of done. An item never delivered starts from Work's Start, so
 * it gets only a `FactoryQueueBlock` with something to say; the section stays mounted regardless,
 * reporting its item to the palette's Deliver commands.
 */
export function FactoryItemSection(props: FactoryItemSectionProps) {
  // A pending action, error or start belongs to one destination and item.
  const key = JSON.stringify([
    props.environmentId,
    props.projectId,
    props.item.ref.sourceId,
    props.item.ref.itemId,
  ]);
  return <ItemSection key={key} {...props} />;
}

/**
 * Tells Work whether Factory holds the item, by calling `children` with that answer, or with null
 * until the deliveries load: while a delivery is neither done nor cancelled, or the item is queued.
 */
function FactoryItemHold({
  environmentId,
  projectId,
  item,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: Pick<WorkItemSummary, "ref" | "status" | "labels"> &
    Partial<Pick<WorkItemSummary, "held">>;
  readonly children: (hold: WorkItemHold | null) => ReactNode;
}) {
  const { destination } = useFactoryDeliverState({ environmentId, projectId, itemRef: item.ref });
  const settings = useEnvironmentQuery(
    factoryEnvironment.settings({ environmentId, input: { projectId } }),
  );
  return children(
    factoryItemHold({
      environmentId,
      itemRef: item.ref,
      ...destination,
      item,
      settings: settings.data,
      queueLeadsFirst: false,
    }),
  );
}

FactoryItemSection.Hold = FactoryItemHold;

type Action = "start" | "stop" | "resume" | "cancel";

function ItemSection({
  environmentId,
  projectId,
  item,
  onStart,
  openThread = false,
  onReleaseResult,
}: FactoryItemSectionProps) {
  const navigate = useNavigate();
  const gt = useGT();
  const messages = useMessages();
  const projects = useProjects();
  const threads = useThreadShells();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const target = { environmentId, projectId, itemRef: item.ref };
  const { destination, deliveriesQuery } = useFactoryDeliverState(target);
  const pullRequestThreadId = factoryPullRequestThreadId(destination.deliveries, item.ref);
  const pullRequestThread = useQuietThreadShell(
    pullRequestThreadId === null ? null : scopeThreadRef(environmentId, pullRequestThreadId),
  );
  const permitted = {
    start: destination.startPermitted,
    stop: useAtomValue(factoryEnvironment.stop.permissionAtom(environmentId)),
    resume: useAtomValue(factoryEnvironment.resume.permissionAtom(environmentId)),
    cancel: useAtomValue(factoryEnvironment.cancel.permissionAtom(environmentId)),
  };
  const planPermitted = {
    update: useAtomValue(factoryEnvironment.updatePlan.permissionAtom(environmentId)),
    approve: useAtomValue(factoryEnvironment.approvePlan.permissionAtom(environmentId)),
    reject: useAtomValue(factoryEnvironment.rejectPlan.permissionAtom(environmentId)),
    replan: useAtomValue(factoryEnvironment.replan.permissionAtom(environmentId)),
  };
  const start = useFactoryStart();
  const stop = useAtomCommand(factoryEnvironment.stop);
  const resume = useAtomCommand(factoryEnvironment.resume);
  const cancel = useAtomCommand(factoryEnvironment.cancel);
  const [pending, setPending] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The delivery the open cancel confirmation was opened for, and what it said cancelling ends.
  const [confirmingCancel, setConfirmingCancel] = useState<FactoryCancelConfirmation | null>(null);
  const [detailsFold, setDetailsFold] = useState<FactoryDetailsFold | null>(null);
  const settings = useEnvironmentQuery(
    factoryEnvironment.settings({ environmentId, input: { projectId } }),
  );
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  // A listing carries no stage usage; the delivery's own read, which Details makes anyway, does.
  const shown =
    destination.deliveries === null ? undefined : currentDelivery(destination.deliveries, item.ref);
  const record = useEnvironmentQuery(
    shown === undefined
      ? null
      : factoryEnvironment.delivery({ environmentId, input: { deliveryId: shown.deliveryId } }),
  );

  const view = factoryItemSection(
    {
      environmentId,
      itemRef: item.ref,
      ...destination,
      deliveries: factoryWithStageUsage(destination.deliveries, record.data),
      permitted,
      pullRequestThread,
      ...(item.status === undefined ||
      item.nativeStatus === undefined ||
      item.assignee === undefined
        ? {}
        : {
            item: {
              status: item.status,
              nativeStatus: item.nativeStatus,
              assignee: item.assignee,
              ...(item.held === undefined ? {} : { held: item.held }),
              ...(item.labels === undefined ? {} : { labels: item.labels }),
            },
          }),
      startsAutomatically:
        settings.data === undefined || settings.data === null
          ? undefined
          : settings.data.pipeline.start === "automatic",
      queueAgainPermitted: onReleaseResult !== undefined,
      nowMs,
      merge: settings.data?.pipeline.merge,
    },
    messages,
  );
  const cancelling = cancelConfirmationTarget(view, confirmingCancel);
  // Adjusted during render: a confirmation whose delivery was replaced, can no longer be
  // cancelled or would now end other deliveries closes, and does not come back if that delivery
  // becomes cancellable again.
  if (confirmingCancel !== null && cancelling === null) setConfirmingCancel(null);
  const command =
    (execute: () => Promise<AtomCommandResult<FactoryDelivery, unknown>>) => async () => {
      const result = await execute();
      return result._tag === "Failure" ? factoryErrorText(result.cause) : null;
    };
  const mergeReference = factoryMergeReference({
    projectId,
    readyForReview: view?.delivery.nextAction.readyForReview ?? false,
    pullRequest: destination.deliveries?.find(
      ({ deliveryId }) => deliveryId === view?.delivery.deliveryId,
    )?.pullRequest,
    thread: pullRequestThread,
  });
  const mergingDelivery = view?.delivery.deliveryId;
  const merge = useFactoryMerge({
    environmentId,
    projectId,
    reference: mergeReference,
    delivery:
      mergingDelivery === undefined
        ? null
        : {
            deliveryId: mergingDelivery,
            itemRef: item.ref,
            itemKey: item.key,
            invalid: item.invalid === undefined ? undefined : item.invalid !== null,
          },
  });
  const busy = pending !== null || merge.merging;
  // What the queue block of an item never delivered says; it renders nothing while `none`.
  const firstQueue =
    item.status === undefined || item.labels === undefined
      ? "none"
      : factoryQueueState({
          item: { ...item, status: item.status, labels: item.labels },
          settings: settings.data,
          deliveryInProgress: false,
        });
  const firstDelivery =
    view === null &&
    item.status === "todo" &&
    factoryDeliverable({ ...destination, environmentId, itemRef: item.ref });
  const queueProps = {
    environmentId,
    projectId,
    item,
    deliveries: destination.deliveries,
    openThread,
  };
  const queueBlock = <FactoryQueueBlock {...queueProps} />;
  const queueShown = firstDelivery || view?.delivery.ended === true;
  const { queued, settingsLink: queueLinks } = useFactoryQueueHeader(queueProps, queueShown);
  // The header links to the settings only once Deliver was refused for missing setup.
  const settingsLink =
    useFactorySetupRefusal(target) === null ? null : (
      <FactorySettingsLink environmentId={environmentId} projectId={projectId} />
    );
  /**
   * Runs one command. The view changes only when the change stream refetches the deliveries (or,
   * for a start, once the start's delivery is recorded), so a refused command leaves it as it
   * was, with the refusal shown.
   */
  const run = async (action: Action, execute: () => Promise<string | null>) => {
    setPending(action);
    setError(null);
    const failure = await execute();
    setPending(null);
    if (failure !== null) setError(failure);
  };
  const deliver = async () => {
    if (!(await confirmFactoryDeliver(item, gt`This item waits on you. Deliver anyway?`))) return;
    await run("start", async () => factoryStartRefusalText(await start(target), onStart));
  };
  const gate = factoryItemPlanGate({
    environmentId,
    itemRef: item.ref,
    ...destination,
    permitted: planPermitted,
  });
  const current = view?.delivery;
  const cancelOffered = current !== undefined && factoryCancelOffered(current.controls, gate);
  const control = (action: "resume" | "stop") => {
    if (busy || current === undefined) return;
    const input = { environmentId, input: { deliveryId: current.deliveryId } };
    void run(
      action,
      command(() => (action === "resume" ? resume : stop)(input)),
    );
  };
  const confirmCancel = () => {
    if (busy || current === undefined) return;
    setConfirmingCancel({ deliveryId: current.deliveryId, family: current.family });
  };
  const paletteResume = useStableCallback(() => control("resume"));
  const paletteStop = useStableCallback(() => control("stop"));
  const paletteCancel = useStableCallback(confirmCancel);
  useReportOpenWorkItem({
    ...target,
    key: item.key,
    labels: item.labels,
    openStart: onStart,
    resume: current?.controls.resume === true ? paletteResume : undefined,
    stop: current?.controls.stop === true ? paletteStop : undefined,
    cancel: cancelOffered ? paletteCancel : undefined,
  });
  const errorLine = error !== null ? <FdInlineError>{error}</FdInlineError> : null;
  const sectionTitle = <T context="feature that delivers work items">Factory</T>;
  const sectionLabel = gt({ context: "feature that delivers work items" })`Factory`;

  // The card would arrive above the item's threads and description and push them down. Only an
  // item that can show it holds its place: one with a queue block to show, or one Factory linked a
  // thread to; a placeholder that then closes would move them up instead.
  const loading =
    destination.supported &&
    destination.connected &&
    deliveriesQuery.data === null &&
    deliveriesQuery.error === null &&
    (item.status === undefined ||
      item.links === undefined ||
      (item.status === "todo" && destination.startPermitted && firstQueue !== "none") ||
      item.links.some((link) => link.origin === "factory"));
  if (loading) {
    return (
      <FdSectionLoading label={gt`Loading Factory…`} data-testid={FACTORY_ITEM_SECTION_TEST_ID} />
    );
  }

  if (view === null) {
    return (
      <>
        {firstDelivery && (firstQueue !== "none" || error !== null) ? (
          <WorkPanelSection
            data-testid={FACTORY_ITEM_SECTION_TEST_ID}
            title={sectionTitle}
            label={sectionLabel}
            actions={queueLinks || settingsLink === null ? undefined : settingsLink}
          >
            {queueBlock}
            {errorLine}
          </WorkPanelSection>
        ) : null}
        {deliveriesQuery.error === null ? null : (
          <FdInlineError>{deliveriesQuery.error}</FdInlineError>
        )}
      </>
    );
  }
  const delivery = view.delivery;
  const { outOfQueue } = view;
  const fold = factoryDetailsFold(delivery, detailsFold);
  // Adjusted during render: the fold is held, so a status change never shuts it on a reader.
  if (fold !== detailsFold) setDetailsFold(fold);
  const detailsOpen = fold.open;
  // Queued again after an ended delivery: the card leads with the queue, not the old outcome.
  const queuedAgain = delivery.ended && queued;
  // The panel's header shows the Work status and assignee, and this section's the delivery's.
  const unshownFacts = delivery.facts.filter((fact) => fact.key === "queue");
  /** Opens the thread whose checkout holds the pull request's changes, on all of them. */
  const reviewChanges = (thread: ScopedThreadRef) => {
    useDiffPanelStore.getState().selectGitScope(thread, "branch");
    useRightPanelStore.getState().open(thread, "diff");
    void navigate({ to: "/$environmentId/$threadId", params: thread });
  };

  const listed = destination.deliveries?.find(
    ({ deliveryId }) => deliveryId === delivery.deliveryId,
  );
  const blocked = listed?.status === "blocked";
  const blockedLine = listed === undefined ? undefined : factoryBlockedLine(listed, messages);
  const atVerify = listed !== undefined && factoryBlockedAtVerify(listed);
  const verifyCard =
    listed === undefined
      ? null
      : factoryVerifyBlockCard(
          listed,
          { verifyCommand: settings.data?.verifyCommand, nowMs },
          messages,
        );
  const settingsLeads = verifyCard?.lead === "settings";
  // Settings can change the outcome only of a delivery blocked at its verify.
  const blockedSettingsLink = atVerify ? (
    <FactorySettingsLink
      environmentId={environmentId}
      projectId={projectId}
      section="factory-verify"
      leads={settingsLeads}
    />
  ) : null;
  const pipeline = settings.data?.pipeline;
  const stageStrip =
    listed === undefined || delivery.ended
      ? []
      : factoryStageStrip(pipeline === undefined ? listed : { ...listed, pipeline }, messages);
  const took = listed === undefined ? undefined : factoryDeliveryTook(listed, messages);
  const lastReview =
    delivery.nextAction.readyForReview || (listed !== undefined && factoryBlockedByReview(listed))
      ? listed?.reviews.at(-1)
      : undefined;
  const reviewerNotes =
    lastReview === undefined ? [] : factoryReviewNotes(lastReview, messages).notes;
  const { title, detail } = delivery.nextAction;
  const detailClass =
    delivery.nextAction.titleRestatesStatus && delivery.nextAction.forYou
      ? "text-xs"
      : "text-muted-foreground text-xs";
  const pullRequestUrl = delivery.nextAction.pullRequestUrl;
  // The one way on for a delivery at rest; taking a stop back is the lesser choice, and so is a
  // Resume that would run the verify that blocked it again, or that cannot move it.
  const resumeLeads =
    delivery.controls.resume &&
    delivery.nextAction.forYou &&
    !settingsLeads &&
    !merge.offered &&
    factoryResumeMoves(listed?.blockReason);
  // Filled when it is the one way on, so it leads its row; beside a filled move it is an outlined
  // icon, as a card holds at most one filled button.
  const pullRequestFilled =
    pullRequestUrl !== null &&
    !merge.offered &&
    !delivery.mergesAutomatically &&
    !resumeLeads &&
    !settingsLeads;
  const openPullRequest =
    pullRequestUrl === null ? null : pullRequestFilled ? (
      <Button size="xs" render={<a href={pullRequestUrl} target="_blank" rel="noreferrer" />}>
        <T>Open pull request</T>
        <FdExternalLinkIcon />
      </Button>
    ) : (
      <Button
        size="icon-xs"
        variant="outline"
        aria-label={gt`Open pull request`}
        title={gt`Open pull request`}
        render={<a href={pullRequestUrl} target="_blank" rel="noreferrer" />}
      >
        <FdExternalLinkIcon />
      </Button>
    );
  const actions =
    merge.offered ||
    pullRequestUrl !== null ||
    delivery.nextAction.reviewThread !== null ||
    delivery.controls.stop ||
    delivery.controls.resume ||
    cancelOffered ||
    blocked ? (
      <div className={FACTORY_DELIVERY_ACTIONS_CLASS}>
        {settingsLeads ? blockedSettingsLink : null}
        {pullRequestFilled ? openPullRequest : null}
        {merge.offered ? (
          <FactoryMergeButton merging={merge.merging} disabled={busy} onClick={merge.confirm} />
        ) : null}
        {delivery.controls.resume ? (
          <Button
            size="xs"
            variant={resumeLeads ? "default" : "outline"}
            disabled={busy}
            onClick={() => control("resume")}
          >
            {pending === "resume" ? gt`Resuming…` : gt({ context: "verb" })`Resume`}
          </Button>
        ) : null}
        {delivery.controls.stop ? (
          <Button size="xs" variant="outline" disabled={busy} onClick={() => control("stop")}>
            {pending === "stop" ? gt`Stopping…` : gt`Stop after this stage`}
          </Button>
        ) : null}
        {delivery.nextAction.reviewThread !== null ? (
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => {
              const { reviewThread } = delivery.nextAction;
              if (reviewThread !== null) reviewChanges(reviewThread);
            }}
          >
            <T>Review changes</T>
          </Button>
        ) : null}
        {pullRequestFilled ? null : openPullRequest}
        {settingsLeads ? null : blockedSettingsLink}
        {cancelOffered ? (
          <>
            <div className="flex-1" />
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`More delivery actions`}
                    disabled={busy}
                  />
                }
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem variant="destructive" disabled={busy} onClick={confirmCancel}>
                  {pending === "cancel" ? gt`Cancelling…` : gt`Cancel delivery`}
                </MenuItem>
              </MenuPopup>
            </Menu>
          </>
        ) : null}
      </div>
    ) : null;

  return (
    <WorkPanelSection
      data-testid={FACTORY_ITEM_SECTION_TEST_ID}
      title={sectionTitle}
      label={sectionLabel}
      status={
        queuedAgain ? (
          <FactoryStatusBadge
            presentation={{ word: factoryStatusWord("queued", messages), tone: "idle" }}
          />
        ) : (
          <>
            <FactoryStatusBadge presentation={delivery.presentation} />
            {outOfQueue !== null ? (
              <span className="truncate text-muted-foreground text-xs">{outOfQueue.when}</span>
            ) : delivery.endedWhen !== undefined ? (
              <span className="truncate text-muted-foreground text-xs">{delivery.endedWhen}</span>
            ) : delivery.ended || listed === undefined ? null : took !== undefined ? (
              <span className="truncate text-muted-foreground text-xs">{took}</span>
            ) : (
              <FdRelativeTime at={listed.createdAt} className="text-muted-foreground text-xs" />
            )}
          </>
        )
      }
      actions={
        <>
          {/* The blocked card and the queue block's line carry their own link. */}
          {blocked || (delivery.ended && queueLinks) ? null : settingsLink}
          {outOfQueue?.queueAgain === true && onReleaseResult !== undefined ? (
            <Button
              size="xs"
              disabled={busy}
              onClick={() => onReleaseResult(factoryQueuedAgainText(item.key, messages))}
            >
              {messages(FACTORY_OUT_OF_QUEUE_TEXT.queueAgain)}
            </Button>
          ) : null}
          {view.deliverAgain ? (
            <Button
              size="xs"
              variant={
                view.deliverAgainLeads && outOfQueue?.queueAgain !== true ? "default" : "outline"
              }
              disabled={busy}
              onClick={() => void deliver()}
            >
              {pending === "start" ? (
                <>
                  <Spinner />
                  {gt({ context: "a Factory delivery is starting" })`Delivering…`}
                </>
              ) : (
                <>
                  <FactoryIcon />
                  {outOfQueue?.queueAgain === true ? (
                    messages(FACTORY_OUT_OF_QUEUE_TEXT.deliverNow)
                  ) : (
                    <T>Deliver again</T>
                  )}
                </>
              )}
            </Button>
          ) : null}
        </>
      }
    >
      {delivery.ended && !queuedAgain && outOfQueue !== null ? (
        <p className="text-muted-foreground text-xs">{outOfQueue.line}</p>
      ) : null}
      {delivery.childRollup !== undefined ? (
        <p className="text-muted-foreground text-xs">{delivery.childRollup}</p>
      ) : null}
      {delivery.ended ? <DeliverySummary parts={delivery.summaryParts} /> : null}
      {!delivery.ended ? (
        <FdCard className="text-sm" aria-label={gt`What this delivery needs next`}>
          {/* A card waiting on the owner says why and what to do before its buttons. */}
          {delivery.nextAction.forYou ? null : actions}
          {blockedLine === undefined ? null : <p className="font-medium">{blockedLine.text}</p>}
          {blockedLine?.command === undefined ? null : (
            <CommandBlock command={blockedLine.command} />
          )}
          <FactoryStageStrip steps={stageStrip} waitsOnOwner={delivery.nextAction.forYou} />
          {delivery.nextAction.titleRestatesStatus || title === undefined ? null : (
            <p className={delivery.nextAction.forYou ? "font-medium" : "text-muted-foreground"}>
              {title}
            </p>
          )}
          {blocked ? (
            // An owner's decision lists its questions one to a line.
            <p className={`${detailClass} whitespace-pre-line`}>{delivery.needsYou ?? detail}</p>
          ) : detail === undefined ? null : (
            <p className={detailClass}>{detail}</p>
          )}
          {!blocked ? null : verifyCard !== null ? (
            verifyCard.line === null ? null : (
              <p className="text-muted-foreground text-xs">{verifyCard.line}</p>
            )
          ) : delivery.nextAction.step !== undefined ? (
            <p className="text-muted-foreground text-xs">{delivery.nextAction.step}</p>
          ) : null}
          {delivery.nextAction.forYou ? actions : null}
          <ReviewerNotesForYou notes={reviewerNotes} folded={blockedLine !== undefined} />
          <DeliverySummary parts={delivery.summaryParts} />
          {blocked ? (
            <BlockedDeliveryLog environmentId={environmentId} deliveryId={delivery.deliveryId} />
          ) : null}
          {delivery.capacityNote !== undefined ? (
            <p className="text-muted-foreground text-xs">{delivery.capacityNote}</p>
          ) : null}
        </FdCard>
      ) : null}
      {delivery.ended ? queueBlock : null}
      {errorLine}
      {gate !== null ? (
        // A draft belongs to one delivery; another delivery's plan starts a draft of its own.
        <FactoryPlanGate
          key={JSON.stringify([gate.destination.environmentId, gate.destination.deliveryId])}
          gate={gate}
          itemKey={item.key}
        />
      ) : null}
      <PendingActionsList
        pending={delivery.pendingActions}
        shownItem={item.ref}
        projectName={(id) =>
          projects.find((project) => project.id === id && project.environmentId === environmentId)
            ?.title
        }
        threadName={(id) =>
          threads.find((thread) => thread.id === id && thread.environmentId === environmentId)
            ?.title
        }
        onOpenThread={(threadId) =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId, threadId },
          })
        }
        onOpenItem={(ref, itemProjectId) =>
          void navigate(workItemLinkTarget({ environmentId, projectId: itemProjectId, ref }))
        }
      />
      {deliveriesQuery.error !== null ? (
        <FdInlineError>{deliveriesQuery.error}</FdInlineError>
      ) : null}
      <FdFold
        key={delivery.deliveryId}
        className="text-xs"
        summary={<T context="heading of a delivery's folded record">Details</T>}
        open={detailsOpen}
        onOpenChange={(open) =>
          setDetailsFold({ deliveryId: delivery.deliveryId, open, byPerson: true })
        }
      >
        <div className="space-y-2 pt-2">
          {delivery.detailsNotes.map((note) => (
            <p key={note} className="text-muted-foreground">
              {note}
            </p>
          ))}
          {/* At verify, the card says whether Resume can change anything; what it does is here. */}
          {blocked && verifyCard !== null && delivery.nextAction.step !== undefined ? (
            <p className="text-muted-foreground">{delivery.nextAction.step}</p>
          ) : null}
          {delivery.ended && delivery.nextAction.pullRequestUrl !== null ? (
            <Button
              size="xs"
              variant="outline"
              render={
                <a href={delivery.nextAction.pullRequestUrl} target="_blank" rel="noreferrer" />
              }
            >
              <T>Open pull request</T>
              <FdExternalLinkIcon />
            </Button>
          ) : null}
          {delivery.counters === null ? null : (
            <div className="space-y-1" aria-label={gt`Delivery counts`}>
              <h4 className="font-medium text-muted-foreground text-xs">
                <T>Rounds used</T>
              </h4>
              <dl className="grid grid-cols-[fit-content(50%)_minmax(0,1fr)] gap-x-3 wrap-anywhere text-xs">
                {delivery.counters.lines.map((line) => (
                  <div key={line.key} className="contents">
                    <dt className="text-muted-foreground">{line.label}</dt>
                    <dd className="tabular-nums">{line.text}</dd>
                  </div>
                ))}
                {delivery.counters.attempts !== undefined ? (
                  <div className="contents">
                    <dt className="text-muted-foreground">
                      <T>Attempts run</T>
                    </dt>
                    <dd className="tabular-nums">{delivery.counters.attempts}</dd>
                  </div>
                ) : null}
              </dl>
              {delivery.counters.scope !== undefined ? (
                <p className="text-muted-foreground text-xs">{delivery.counters.scope}</p>
              ) : null}
            </div>
          )}
          {delivery.usage === null ? null : (
            <dl
              className="grid grid-cols-[fit-content(50%)_minmax(0,1fr)] gap-x-3 wrap-anywhere text-xs"
              aria-label={gt`Token usage`}
            >
              <div className="contents">
                <dt className="text-muted-foreground">
                  <T>Tokens used</T>
                </dt>
                <dd className="tabular-nums">{delivery.usage.line}</dd>
              </div>
              {delivery.usage.peakContext === undefined ? null : (
                <div className="contents">
                  <dt className="text-muted-foreground">
                    <T>Highest context</T>
                  </dt>
                  <dd className="tabular-nums">{delivery.usage.peakContext}</dd>
                </div>
              )}
            </dl>
          )}
          {delivery.history.length > 0 ? (
            <StageHistory
              rows={delivery.history}
              timestampFormat={timestampFormat}
              onOpenThread={(thread) =>
                void navigate({ to: "/$environmentId/$threadId", params: thread })
              }
            />
          ) : null}
          {delivery.receipts.length > 0 || delivery.reviews.length > 0 ? (
            <FdCard className="text-xs" aria-label={gt`Receipts and reviews`}>
              <p className="text-muted-foreground">
                <T>Receipts and reviews</T>
              </p>
              {delivery.receipts.map((receipt) => (
                <p key={receipt.key}>
                  <T>
                    Verify: <Var>{receipt.text}</Var>
                  </T>
                </p>
              ))}
              {delivery.reviews.map((review) => (
                <ReviewEvidence key={review.key} review={review} />
              ))}
            </FdCard>
          ) : null}
          {unshownFacts.length > 0 || delivery.branch !== undefined ? (
            <div className="space-y-1">
              <h4 className="font-medium text-muted-foreground text-xs">
                <T>Item and delivery</T>
              </h4>
              <dl
                className="grid grid-cols-[fit-content(50%)_minmax(0,1fr)] gap-x-3 wrap-anywhere text-xs"
                aria-label={gt`Item facts`}
              >
                {unshownFacts.map((fact) => (
                  <div key={fact.key} className="contents">
                    <dt className="text-muted-foreground">{fact.label}</dt>
                    <dd>{fact.value}</dd>
                  </div>
                ))}
                {delivery.branch === undefined ? null : (
                  <div className="contents">
                    <dt className="text-muted-foreground">
                      <T context="git branch">Branch</T>
                    </dt>
                    <dd>
                      <span className="break-all font-mono">{delivery.branch}</span>
                      {delivery.branchCleanup === undefined ? null : (
                        <span className="block text-muted-foreground">
                          {delivery.branchCleanup}
                        </span>
                      )}
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          ) : null}
          <DeliveryRoles environmentId={environmentId} deliveryId={delivery.deliveryId} />
        </div>
      </FdFold>
      {merge.dialog}
      <CancelDeliveryDialog
        open={cancelling !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmingCancel(null);
        }}
        subject={item.key}
        family={confirmingCancel?.family ?? "single"}
        disabled={cancelling === null || busy}
        onConfirm={() => {
          if (cancelling === null) return;
          setConfirmingCancel(null);
          void run(
            "cancel",
            command(() => cancel({ environmentId, input: { deliveryId: cancelling } })),
          );
        }}
      />
    </WorkPanelSection>
  );
}

/**
 * A blocked delivery's failed verify output end. A listing does not carry the log, so this reads the
 * one delivery itself and shows nothing until that answers or when it has none. The log is rendered
 * as text, never as HTML or Markdown.
 */
function BlockedDeliveryLog({
  environmentId,
  deliveryId,
}: {
  readonly environmentId: EnvironmentId;
  readonly deliveryId: FactoryDeliveryId;
}) {
  const { data } = useEnvironmentQuery(
    factoryEnvironment.delivery({ environmentId, input: { deliveryId } }),
  );
  const log = data?.blockLog;
  if (log === undefined) return null;
  return (
    <>
      <pre
        // Scrollable, so reachable from the keyboard.
        tabIndex={0}
        className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-sm bg-muted p-2 font-mono text-xs"
      >
        {log.text}
      </pre>
      {log.cut ? (
        <p className="text-muted-foreground text-xs">
          <T>Only the end of the output is shown.</T>
        </p>
      ) : null}
    </>
  );
}

/**
 * What each role of the delivery runs on, requested and as its provider reported it. A listing does
 * not carry it, so this reads the one delivery itself and shows nothing until that answers.
 */
function DeliveryRoles({
  environmentId,
  deliveryId,
}: {
  readonly environmentId: EnvironmentId;
  readonly deliveryId: FactoryDeliveryId;
}) {
  const { data } = useEnvironmentQuery(
    factoryEnvironment.delivery({ environmentId, input: { deliveryId } }),
  );
  const messages = useMessages();
  const view = data === null ? null : factoryExecutionView(data, messages);
  if (view === null) return null;
  return (
    // Reference detail, so it stays folded until asked for.
    <FdFold className="text-xs" summary={<T>What each role runs on</T>}>
      <div className="space-y-1 pt-1">
        <dl className="grid grid-cols-[fit-content(50%)_minmax(0,1fr)] gap-x-3 wrap-anywhere">
          {view.roles.map((role) => (
            <div key={role.key} className="contents">
              <dt className="text-muted-foreground">
                {role.label} · {role.binding}
              </dt>
              <dd>{role.reviewed ?? role.requested}</dd>
              {role.reviewed !== undefined ? (
                <>
                  <dt className="text-muted-foreground">
                    <T context="what a role asked for">Requested</T>
                  </dt>
                  <dd>{role.requested}</dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">
                <T>Provider reported</T>
              </dt>
              <dd>{role.acknowledged}</dd>
            </div>
          ))}
        </dl>
        <p className="text-muted-foreground">{view.note}</p>
      </div>
    </FdFold>
  );
}

type TimestampFormat = Parameters<typeof formatDateTimeTimestamp>[1];

/**
 * A delivery's stages, one line each: a review opens to its notes, and a run of verify attempts
 * and repairs opens to a line per attempt.
 */
function StageHistory({
  rows,
  timestampFormat,
  onOpenThread,
}: {
  readonly rows: ReadonlyArray<FactoryHistoryRow>;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (thread: FactoryThreadTarget) => void;
}) {
  const gt = useGT();
  return (
    <div className="space-y-1">
      <h4 className="font-medium text-muted-foreground text-xs">
        <T>Stage history</T>
      </h4>
      <ol className="divide-y rounded-md border text-xs" aria-label={gt`Delivery timeline`}>
        {rows.map((row) => (
          <li key={row.key} className="space-y-1 px-2 py-1.5">
            {row.kind === "verify" ? (
              <FdFold
                summary={
                  <span className="flex min-w-0 flex-1 text-foreground">
                    <HistoryLine
                      title={row.title}
                      round={null}
                      outcome={row.outcome}
                      outcomeTone={row.outcomeTone}
                      detail={row.detail}
                      startedAt={row.startedAt}
                      duration={row.duration}
                      usage={row.usage}
                      thread={null}
                      timestampFormat={timestampFormat}
                      onOpenThread={onOpenThread}
                    />
                  </span>
                }
              >
                <ol className="mt-1 space-y-1 border-s ps-3 ms-1.5">
                  {row.attempts.map((attempt) => (
                    <li key={attempt.key} className="space-y-0.5">
                      <HistoryLine
                        title={attempt.stage}
                        round={attempt.round}
                        outcome={attempt.outcome}
                        outcomeTone={attempt.outcomeTone}
                        detail={undefined}
                        startedAt={attempt.startedAt}
                        duration={attempt.duration}
                        usage={attempt.usage}
                        thread={attempt.thread}
                        timestampFormat={timestampFormat}
                        onOpenThread={onOpenThread}
                      />
                      <AttemptEvidence receipts={attempt.receipts} reviews={attempt.reviews} />
                    </li>
                  ))}
                </ol>
              </FdFold>
            ) : (
              <>
                <HistoryLine
                  title={row.title}
                  round={row.round}
                  outcome={row.outcome}
                  outcomeTone={row.outcomeTone}
                  detail={row.detail}
                  startedAt={row.startedAt}
                  duration={row.duration}
                  usage={row.usage}
                  thread={row.thread}
                  timestampFormat={timestampFormat}
                  onOpenThread={onOpenThread}
                />
                <AttemptEvidence receipts={row.receipts} reviews={row.reviews} />
                <HistoryReviewNotes row={row} />
              </>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** One line of the stage history: what ran, how it went, how long it took and its thread. */
function HistoryLine({
  title,
  round,
  outcome,
  outcomeTone,
  detail,
  startedAt,
  duration,
  usage,
  thread,
  timestampFormat,
  onOpenThread,
}: {
  readonly title: string;
  readonly round: number | null;
  readonly outcome: string;
  readonly outcomeTone: FactoryOutcomeTone;
  readonly detail: string | undefined;
  readonly startedAt: string | undefined;
  readonly duration: string | undefined;
  readonly usage: string | undefined;
  readonly thread: FactoryThreadTarget | null;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (thread: FactoryThreadTarget) => void;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="font-medium">{title}</span>
      {round !== null && round > 1 ? (
        <span className="text-muted-foreground">
          <T>
            Attempt <Var>{round}</Var>
          </T>
        </span>
      ) : null}
      <FdToneBadge tone={FACTORY_OUTCOME_TONE[outcomeTone]}>{outcome}</FdToneBadge>
      {detail !== undefined ? (
        <span className="min-w-0 truncate text-muted-foreground">{detail}</span>
      ) : null}
      <div className="flex-1" />
      {startedAt === undefined ? null : duration !== undefined ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums" />
            }
          >
            {duration}
          </TooltipTrigger>
          <TooltipPopup>
            <T>
              Started <Var>{formatDateTimeTimestamp(startedAt, timestampFormat)}</Var>
            </T>
          </TooltipPopup>
        </Tooltip>
      ) : (
        <span className="text-muted-foreground">
          <T>
            Started{" "}
            <Var>
              <FdRelativeTime at={startedAt} />
            </Var>
          </T>
        </span>
      )}
      {usage === undefined ? null : (
        <span className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">
          {usage}
        </span>
      )}
      {thread !== null ? (
        <Button size="xs" variant="ghost" onClick={() => onOpenThread(thread)}>
          <T>Open thread</T>
        </Button>
      ) : null}
    </div>
  );
}

function AttemptEvidence({
  receipts,
  reviews,
}: {
  readonly receipts: ReadonlyArray<FactoryEvidenceLine>;
  readonly reviews: ReadonlyArray<FactoryReviewLine>;
}) {
  return (
    <>
      {receipts.map((receipt) => (
        <p key={receipt.key}>
          <T>
            Verify: <Var>{receipt.text}</Var>
          </T>
        </p>
      ))}
      {reviews.map((review) => (
        <ReviewEvidence key={review.key} review={review} />
      ))}
    </>
  );
}

/** A review line's notes, folded except under the delivery's last review. */
function HistoryReviewNotes({ row }: { readonly row: FactoryHistoryRow }) {
  const gt = useGT();
  const count = row.notes.length;
  const omitted =
    row.omitted !== undefined ? <p className="ps-3 text-muted-foreground">{row.omitted}</p> : null;
  if (count === 0) return omitted;
  return (
    // Keyed by where it starts, so a reader's toggle stays until a newer review takes the open one.
    <FdFold
      key={String(row.notesOpen)}
      defaultOpen={row.notesOpen}
      summary={gt`${plural({ count }, { one: part`${{ count }} note`, other: part`${{ count }} notes` })}`}
    >
      <div className="space-y-1 pt-1">
        <ReviewNotesList notes={row.notes} />
        {omitted}
      </div>
    </FdFold>
  );
}

/**
 * A review's line and what it raised. Reviewer text is rendered as text, never as HTML or
 * Markdown, so nothing in it can run or link anywhere.
 */
function ReviewEvidence({ review }: { readonly review: FactoryReviewLine }) {
  return (
    <>
      <p>
        <T>
          Review: <Var>{review.text}</Var>
        </T>
      </p>
      <ReviewNotesList notes={review.notes} />
      {review.omitted !== undefined ? (
        <p className="ps-3 text-muted-foreground">{review.omitted}</p>
      ) : null}
    </>
  );
}

/**
 * What a review raised, as plain text: severity, location and the reviewer's words. Never
 * rendered as HTML or Markdown.
 */
function ReviewNotesList({ notes }: { readonly notes: ReadonlyArray<FactoryReviewNote> }) {
  const gt = useGT();
  if (notes.length === 0) return null;
  return (
    <ul className="space-y-1 ps-3" aria-label={gt`Review findings`}>
      {notes.map((note) => (
        <li key={note.key}>
          <p>
            <span className="font-medium">{note.label}</span>
            {note.required ? ` · ${gt({ context: "review finding" })`Required`}` : null}
            {note.blocking ? ` · ${gt({ context: "review finding" })`Blocking`}` : null}
            {note.location !== undefined ? (
              <span className="font-mono text-muted-foreground"> {note.location}</span>
            ) : null}
          </p>
          <ReviewNoteDetail detail={note.detail} />
        </li>
      ))}
    </ul>
  );
}

/** A note's words, cut to three lines with "more" when long; "more" opens it in place. */
function ReviewNoteDetail({ detail }: { readonly detail: string }) {
  const [shown, setShown] = useState(false);
  const folded = !shown && factoryNoteFolds(detail);
  return (
    <>
      <p className={cn("whitespace-pre-wrap break-words", folded && "line-clamp-3")}>{detail}</p>
      {folded ? (
        <button
          type="button"
          className="rounded-sm text-muted-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={() => setShown(true)}
        >
          <T context="opens the rest of a cut review note">more</T>
        </button>
      ) : null}
    </>
  );
}

const CARD_REVIEW_NOTES = 3;

/**
 * The last review's notes on a card that waits on the owner, so a merge does not skip them and a
 * delivery its review blocked says what to fix.
 */
function ReviewerNotesForYou({
  notes,
  folded,
}: {
  readonly notes: ReadonlyArray<FactoryReviewNote>;
  /** Under a blocked card's lead sentence the notes are its evidence, folded. */
  readonly folded: boolean;
}) {
  const gt = useGT();
  if (notes.length === 0) return null;
  const count = notes.length;
  const more = count - CARD_REVIEW_NOTES;
  const heading = gt`${plural({ count }, { one: part`The reviewer left ${{ count }} note for you.`, other: part`The reviewer left ${{ count }} notes for you.` })}`;
  const body = (
    <>
      <ReviewNotesList notes={notes.slice(0, CARD_REVIEW_NOTES)} />
      {more > 0 ? (
        <p className="ps-3 text-muted-foreground">{gt`${{ more }} more under Details`}</p>
      ) : null}
    </>
  );
  return (
    <div className="space-y-1 text-xs" aria-label={gt`Reviewer notes`}>
      {folded ? (
        <FdFold summary={heading}>
          <div className="space-y-1 pt-1">{body}</div>
        </FdFold>
      ) : (
        <>
          <p className="font-medium">{heading}</p>
          {body}
        </>
      )}
    </div>
  );
}

/**
 * The delivery card's buttons, on one row while they fit, so a change of state changes what it
 * says, not where it is; a panel too narrow for them wraps them rather than scrolling sideways.
 */
// Cancel delivery, the least used move, sits in the … menu so the row keeps to one line; wrapping
// stays only as the fallback that spares a narrow panel a sideways scroll.
export const FACTORY_DELIVERY_ACTIONS_CLASS = "flex flex-wrap items-center gap-2";

/** The delivery's one line of facts; see the view's `summary`. */
function DeliverySummary({ parts }: { readonly parts: ReadonlyArray<FactoryChangePart> }) {
  return parts.length === 0 ? null : (
    <p className="text-muted-foreground text-xs">
      {parts.map((entry, index) => (
        <span key={entry.text}>
          {index > 0 ? " · " : null}
          <DeliveryChangePart part={entry} />
        </span>
      ))}
    </p>
  );
}

/** A summary part with the commit it names in mono and the pull request it names as a link. */
function DeliveryChangePart({ part }: { readonly part: FactoryChangePart }) {
  const named = part.commit ?? part.pullRequest?.text;
  const at = named === undefined ? -1 : part.text.indexOf(named);
  if (named === undefined || at < 0) return part.text;
  const url = part.pullRequest?.url ?? null;
  return (
    <>
      {part.text.slice(0, at)}
      {part.commit !== undefined ? (
        <span className="font-mono">{named}</span>
      ) : url !== null ? (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          {named}
        </a>
      ) : (
        named
      )}
      {part.text.slice(at + named.length)}
    </>
  );
}
