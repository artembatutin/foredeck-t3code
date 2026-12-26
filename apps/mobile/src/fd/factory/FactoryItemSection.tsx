import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  currentDelivery,
  FACTORY_CANCEL_TEXT,
  FACTORY_OUT_OF_QUEUE_TEXT,
  FACTORY_QUEUE_TEXT,
  factoryCancelOffered,
  type FactoryDeliveryView,
  factoryDetailsFold,
  type FactoryDetailsFold,
  factoryExecutionView,
  type FactoryHistoryRow,
  factoryItemHold,
  factoryMergeReference,
  type FactoryOutcomeTone,
  factoryPullRequestThreadId,
  factoryQueuedAgainText,
  type FactoryReviewLine,
  factoryStageStrip,
  factoryStartRefusalText,
  type FactoryStartFailure,
  type FactoryThreadTarget,
  FACTORY_VERIFY_SETTINGS_TEXT,
  type FactoryVerifyBlockCard,
  factoryVerifyBlockCard,
  factoryThreadDeliveries,
} from "@t3tools/client-runtime/fd/factory";
import {
  type WorkItemHold,
  workSettingsLinkLabel,
} from "@t3tools/client-runtime/fd/work-management";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { part, plural, T, useGT, useMessages, Var } from "gt-react-native";
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { StatusPill } from "../../components/StatusPill";
import { useOpenWorkspaceDetail } from "../../features/layout/useOpenWorkspaceDetail";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useNowMinuteMs } from "../../lib/clock";
import { useProjects, useQuietThreadShell, useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { SectionTitle } from "./Control";
import { FactoryPlanGate } from "./FactoryPlanGate";
import { confirmFactoryDeliver } from "./confirmNeedsOwner";
import { FactoryQueueBlock, type FactoryQueueItem } from "./FactoryQueueBlock";
import { FactoryRepositoryList } from "./FactoryRepositoryList";
import { FactoryReviewBlockNotes, FactoryReviewNotesList } from "./FactoryReviewNotes";
import { FactoryStageStrip } from "./FactoryStageStrip";
import {
  factoryCommandError,
  type MobileCancelConfirmation,
  mobileBlockedLead,
  mobileCancelTarget,
  mobileFactoryItemSection,
  mobileNextActionLead,
  mobilePendingActionRows,
} from "./itemSection";
import { mobilePlanGate } from "./planGate";
import { factoryEnvironment } from "./state";
import { useFactoryDeliverState, useFactoryStart } from "./useFactoryDeliver";
import { type FactoryMerge, FactoryMergeButton, useFactoryMerge } from "./useFactoryMerge";

interface FactoryItemSectionProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: FactoryQueueItem &
    Pick<WorkItemSummary, "key"> &
    Partial<Pick<WorkItemSummary, "nativeStatus" | "assignee">>;
  /** Opens Work's start sheet for the item, whose Factory block sets up a refused start. */
  readonly onStart?: (() => void) | undefined;
  /** Whether a linked thread of the item is open, which Factory waits on before it starts it. */
  readonly openThread?: boolean;
  /** Releases the item's held result under this title, with an Undo; undefined without the grant. */
  readonly onReleaseResult?: ((title: string) => void) | undefined;
}

/**
 * The Work item screen's Factory section: the current delivery, its record in a Details fold, and
 * Deliver again once it ended. An item never delivered gets only `FactoryQueueBlock`, often
 * nothing; its first delivery starts from Work's start sheet. Registered by the app's Stack.
 */
export function FactoryItemSection(props: FactoryItemSectionProps) {
  // A pending action or error belongs to one destination and item.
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
  // An item never delivered starts from Work's start sheet; this section offers it only Queue.
  return children(
    factoryItemHold({
      environmentId,
      itemRef: item.ref,
      ...destination,
      item,
      settings: settings.data,
      queueLeadsFirst: true,
    }),
  );
}

FactoryItemSection.Hold = FactoryItemHold;

/** Tells the item screen which of the item's deliveries each linked thread belongs to. */
function FactoryThreadDeliveries({
  environmentId,
  projectId,
  item,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: Pick<WorkItemSummary, "ref">;
  readonly children: (deliveryOf: ReturnType<typeof factoryThreadDeliveries> | null) => ReactNode;
}) {
  const m = useMessages();
  const { destination } = useFactoryDeliverState({ environmentId, projectId, itemRef: item.ref });
  const { deliveries } = destination;
  return children(deliveries === null ? null : factoryThreadDeliveries(deliveries, item.ref, m));
}

FactoryItemSection.ThreadDeliveries = FactoryThreadDeliveries;

type Action = "stop" | "resume" | "cancel" | "start";

const OUTCOME_CLASSES: Record<FactoryOutcomeTone, string> = {
  success: "text-sm font-t3-medium text-adaptive-emerald-600-400",
  error: "text-sm font-t3-medium text-danger-foreground",
  warning: "text-sm font-t3-medium text-adaptive-amber-700-300",
  active: "text-sm font-t3-medium text-primary-text",
  neutral: "text-sm text-foreground-muted",
};

function ItemSection({
  environmentId,
  projectId,
  item,
  onStart,
  openThread: threadOpen = false,
  onReleaseResult,
}: FactoryItemSectionProps) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const openDetail = useOpenWorkspaceDetail();
  const projects = useProjects();
  const threads = useThreadShells();
  const target = { environmentId, projectId, itemRef: item.ref };
  const { destination, connectionState, deliveriesQuery } = useFactoryDeliverState(target);
  const pullRequestThreadId = factoryPullRequestThreadId(destination.deliveries, item.ref);
  const pullRequestThread = useQuietThreadShell(
    pullRequestThreadId === null ? null : scopeThreadRef(environmentId, pullRequestThreadId),
  );
  const refreshDeliveries = deliveriesQuery.refresh;
  // The item screen's own refresh knows nothing of Factory, so coming back to it reads again.
  useFocusEffect(
    useCallback(() => {
      refreshDeliveries();
    }, [refreshDeliveries]),
  );
  const permitted = {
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
  const stop = useAtomCommand(factoryEnvironment.stop, { reportFailure: false });
  const resume = useAtomCommand(factoryEnvironment.resume, { reportFailure: false });
  const cancel = useAtomCommand(factoryEnvironment.cancel, { reportFailure: false });
  const [pending, setPending] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startFailure, setStartFailure] = useState<FactoryStartFailure | null>(null);
  const [detailsFold, setDetailsFold] = useState<FactoryDetailsFold | null>(null);
  const settings = useEnvironmentQuery(
    factoryEnvironment.settings({ environmentId, input: { projectId } }),
  );
  const nowMs = useNowMinuteMs();

  const { deliveries, started } = destination;
  // A listing carries no stage usage; the delivery's own read, which its roles need anyway, does.
  const shown = deliveries === null ? undefined : currentDelivery(deliveries, item.ref);
  const record = useEnvironmentQuery(
    shown === undefined
      ? null
      : factoryEnvironment.delivery({ environmentId, input: { deliveryId: shown.deliveryId } }),
  );
  const section = mobileFactoryItemSection(
    {
      environmentId,
      itemRef: item.ref,
      supported: destination.supported,
      connectionState,
      deliveries,
      record: record.data,
      started,
      permitted,
      startPermitted: destination.startPermitted,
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
      repositoryMergeOrder: settings.data?.repositoryMergeOrder,
    },
    messages,
  );
  const outOfQueue = section?.outOfQueue ?? null;
  const view = section?.delivery ?? null;
  const listed = deliveries?.find(({ deliveryId }) => deliveryId === view?.deliveryId);
  const verifyCard =
    listed === undefined
      ? null
      : factoryVerifyBlockCard(
          listed,
          { verifyCommand: settings.data?.verifyCommand, nowMs },
          messages,
        );
  const pipeline = settings.data?.pipeline;
  const stageStrip =
    listed === undefined || view?.ended !== false
      ? []
      : factoryStageStrip(pipeline === undefined ? listed : { ...listed, pipeline }, messages);
  const blockedLead =
    view === null || view.ended
      ? null
      : mobileBlockedLead(
          listed,
          verifyCard === null ? view.nextAction.detail : (view.needsYou ?? view.nextAction.detail),
          messages,
        );
  const openSettings = () => navigation.navigate("FactorySettings", { environmentId, projectId });
  const fold = view === null ? null : factoryDetailsFold(view, detailsFold);
  // Adjusted during render: the fold is held, so a status change never shuts it on a reader.
  if (fold !== detailsFold) setDetailsFold(fold);
  const gate = mobilePlanGate({
    environmentId,
    itemRef: item.ref,
    planning: destination.planning,
    connectionState,
    deliveries,
    permitted: planPermitted,
  });
  // The confirmation's press reads the view as it is then, not as it was when the alert opened.
  const latestView = useRef(view);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the committed view to an open native Alert's press callback
  useLayoutEffect(() => {
    latestView.current = view;
  });
  const merge = useFactoryMerge({
    environmentId,
    projectId,
    reference: factoryMergeReference({
      projectId,
      readyForReview: view?.nextAction.readyForReview ?? false,
      pullRequest: listed?.pullRequest,
      thread: pullRequestThread,
    }),
    delivery:
      view === null
        ? null
        : {
            deliveryId: view.deliveryId,
            itemRef: item.ref,
            itemKey: item.key,
            invalid: item.invalid !== undefined && item.invalid !== null,
            ...(listed?.repositories === undefined ? {} : { repositories: view.repositories }),
          },
  });

  if (!destination.supported) return null;
  const queueBlock = (standalone: boolean, cardOffersStart = false) => (
    <FactoryQueueBlock
      environmentId={environmentId}
      projectId={projectId}
      item={item}
      deliveries={deliveries}
      standalone={standalone}
      openThread={threadOpen}
      onStart={onStart}
      cardOffersStart={cardOffersStart}
    />
  );
  if (section === null) {
    if (deliveriesQuery.error !== null) {
      return (
        // oxlint-disable-next-line t3code/no-untranslated-copy -- Factory is a product name
        <View className="gap-2" accessibilityLabel="Factory">
          <SectionTitle>
            {/* oxlint-disable-next-line t3code/no-untranslated-copy -- Factory is a product name */}
            Factory
          </SectionTitle>
          <ErrorBanner
            message={gt`Couldn't read Factory deliveries: ${{ error: deliveriesQuery.error }}`}
          />
          <Button label={gt`Try again`} onPress={refreshDeliveries} />
        </View>
      );
    }
    return queueBlock(true);
  }

  /** Runs one command; the view changes only when the change stream refetches the deliveries. */
  const run = async (
    action: Action,
    execute: () => Promise<AtomCommandResult<FactoryDelivery, unknown>>,
  ) => {
    setPending(action);
    setError(null);
    const failure = factoryCommandError(await execute());
    setPending(null);
    if (failure !== null) setError(failure);
  };
  const control = (deliveryId: FactoryDeliveryId) => ({ environmentId, input: { deliveryId } });

  const deliverAgain = async () => {
    const text = {
      question: gt`This item waits on you. Deliver anyway?`,
      cancel: gt`Cancel`,
      deliver: gt`Deliver`,
    };
    if (!(await confirmFactoryDeliver(item, text))) return;
    setPending("start");
    setError(null);
    setStartFailure(null);
    const failure = await start(target);
    setPending(null);
    setStartFailure(factoryStartRefusalText(failure, onStart) === null ? null : failure);
  };

  // The alert says what cancelling ends for the delivery's family, and the press acts only while
  // the delivery is still of that family.
  const confirmCancel = (openedFor: MobileCancelConfirmation) => {
    Alert.alert(
      gt`Cancel the delivery of ${{ item: item.key }}?`,
      messages(FACTORY_CANCEL_TEXT[openedFor.family]),
      [
        { text: gt`Keep it`, style: "cancel" },
        {
          text: gt`Cancel delivery`,
          style: "destructive",
          onPress: () => {
            const cancelled = mobileCancelTarget(latestView.current, openedFor);
            if (cancelled === null) return;
            void run("cancel", () => cancel(control(cancelled)));
          },
        },
      ],
    );
  };

  const openThread = (thread: FactoryThreadTarget) =>
    openDetail({
      name: "Thread",
      params: { environmentId: thread.environmentId, threadId: thread.threadId },
    });

  return (
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Factory is a product name
    <View className="gap-3" accessibilityLabel="Factory">
      <SectionTitle
        trailing={
          view === null ? null : (
            <>
              <StatusPill
                label={view.label}
                size="compact"
                // The same rule as the card below it, so the two never disagree.
                pillClassName={view.nextAction.forYou ? "bg-warning" : "bg-subtle"}
                textClassName={
                  view.nextAction.forYou ? "text-warning-foreground" : "text-foreground-secondary"
                }
              />
              {view.stage !== undefined ? (
                <Text className="text-xs text-foreground-muted">{view.stage}</Text>
              ) : null}
              {outOfQueue !== null ? (
                <Text className="min-w-0 shrink text-xs text-foreground-muted">
                  {outOfQueue.when}
                </Text>
              ) : view.endedWhen !== undefined ? (
                <Text className="min-w-0 shrink text-xs text-foreground-muted">
                  {view.endedWhen}
                </Text>
              ) : null}
            </>
          )
        }
      >
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- Factory is a product name */}
        Factory
      </SectionTitle>
      {outOfQueue !== null ? (
        <Text selectable className="text-xs text-foreground-muted">
          {outOfQueue.line}
        </Text>
      ) : null}
      {view?.childRollup !== undefined ? (
        <Text selectable className="text-xs text-foreground-muted">
          {view.childRollup}
        </Text>
      ) : null}
      {view?.ended === true ? <DeliverySummary line={view.summary} /> : null}
      {blockedLead === null ? null : (
        <Text selectable className="text-sm font-t3-medium text-foreground">
          {blockedLead.text}
        </Text>
      )}
      <FactoryStageStrip steps={stageStrip} />
      {deliveriesQuery.error !== null ? (
        <ErrorBanner
          message={gt`Couldn't refresh Factory deliveries: ${{ error: deliveriesQuery.error }}`}
        />
      ) : null}
      {view !== null && !view.ended ? (
        <NextAction
          view={view}
          cancelOffered={factoryCancelOffered(view.controls, gate)}
          verifyCard={verifyCard}
          delivery={listed}
          blockedDetail={blockedLead === null ? null : { text: blockedLead.detail }}
          onOpenSettings={openSettings}
          pending={pending}
          merge={merge}
          onResume={() => void run("resume", () => resume(control(view.deliveryId)))}
          onStop={() => void run("stop", () => stop(control(view.deliveryId)))}
          onCancel={() => confirmCancel({ deliveryId: view.deliveryId, family: view.family })}
          onReview={() => {
            const thread = view.nextAction.reviewThread;
            if (thread !== null) navigation.navigate("ThreadReview", thread);
          }}
        />
      ) : null}
      {view === null ? null : <FactoryRepositoryList delivery={listed} rows={view.repositories} />}
      {outOfQueue?.queueAgain === true && onReleaseResult !== undefined ? (
        <ListSection>
          <ListActionRow
            icon="tray.and.arrow.down"
            label={messages(FACTORY_OUT_OF_QUEUE_TEXT.queueAgain)}
            description={messages(FACTORY_QUEUE_TEXT.queueNote)}
            disabled={pending !== null}
            onPress={() => onReleaseResult(factoryQueuedAgainText(item.key, messages))}
          />
          {section.deliverAgain ? (
            <View className="border-t border-border-subtle">
              <ListActionRow
                icon="hammer"
                label={messages(FACTORY_OUT_OF_QUEUE_TEXT.deliverNow)}
                description={gt`Factory delivers this item on its own.`}
                loading={pending === "start"}
                disabled={pending !== null}
                onPress={() => void deliverAgain()}
              />
            </View>
          ) : null}
        </ListSection>
      ) : section.deliverAgain ? (
        <ListSection>
          <ListActionRow
            icon="hammer"
            label={gt`Deliver again`}
            description={gt`Factory delivers this item on its own.`}
            loading={pending === "start"}
            disabled={pending !== null}
            onPress={() => void deliverAgain()}
          />
        </ListSection>
      ) : null}
      {view?.ended === true ? queueBlock(false, section.deliverAgain) : null}
      {startFailure !== null ? (
        <>
          <ErrorBanner message={startFailure.message} />
          {startFailure.needsSetup ? (
            <Button
              label={workSettingsLinkLabel("factory", messages)}
              icon="gearshape"
              onPress={openSettings}
            />
          ) : null}
        </>
      ) : null}
      {error !== null ? <ErrorBanner message={error} /> : null}
      {view !== null &&
      (view.pendingActions.rows.length > 0 || view.pendingActions.note !== undefined) ? (
        <ListSection title={gt`Pending actions`} footer={view.pendingActions.note}>
          {mobilePendingActionRows(
            {
              environmentId,
              view,
              shownItem: item.ref,
              projects,
              threads,
            },
            messages,
          ).map(
            (
              { key, label, reason, provenance, target: named, destination: to, projectId: owner },
              index,
            ) => {
              const description = [reason, provenance, named].join("\n");
              return (
                <View
                  key={key}
                  className={index === 0 ? undefined : "border-t border-border-subtle"}
                >
                  {to.type === "thread" ? (
                    <ListRow
                      label={label}
                      description={description}
                      onPress={() => openThread({ environmentId, threadId: to.threadId })}
                    />
                  ) : to.type === "item" ? (
                    <ListRow
                      label={label}
                      description={description}
                      onPress={() =>
                        navigation.navigate("WorkItem", {
                          environmentId,
                          projectId: owner,
                          sourceId: to.item.sourceId,
                          itemId: to.item.itemId,
                        })
                      }
                    />
                  ) : (
                    <ListRowLayout label={label} description={description} />
                  )}
                </View>
              );
            },
          )}
        </ListSection>
      ) : null}
      {gate !== null ? (
        // A draft and a note belong to one delivery; another delivery's plan starts afresh.
        <FactoryPlanGate
          key={JSON.stringify([gate.destination.environmentId, gate.destination.deliveryId])}
          gate={gate}
          itemKey={item.key}
        />
      ) : null}
      {view !== null ? (
        <DeliveryDetails
          environmentId={environmentId}
          view={view}
          step={verifyCard === null ? undefined : view.nextAction.step}
          open={fold?.open === true}
          onToggle={(open) => setDetailsFold({ deliveryId: view.deliveryId, open, byPerson: true })}
          onOpenThread={openThread}
        />
      ) : null}
    </View>
  );
}

/** What the delivery needs next, with everything that line asks for within reach of it. */
function NextAction({
  view,
  cancelOffered,
  verifyCard,
  delivery,
  blockedDetail,
  onOpenSettings,
  pending,
  merge,
  onResume,
  onStop,
  onCancel,
  onReview,
}: {
  readonly view: FactoryDeliveryView;
  /** See `factoryCancelOffered`. */
  readonly cancelOffered: boolean;
  /** Set while it is blocked at verify and the server said whether Resume can change anything. */
  readonly verifyCard: FactoryVerifyBlockCard | null;
  /** Its row in the project's deliveries, which holds its reviews; undefined until listed. */
  readonly delivery: FactoryDelivery | undefined;
  /** Set while it is blocked: what the card says under the lead above its stage strip. */
  readonly blockedDetail: { readonly text: string | undefined } | null;
  readonly onOpenSettings: () => void;
  readonly pending: Action | null;
  readonly merge: FactoryMerge;
  readonly onResume: () => void;
  readonly onStop: () => void;
  readonly onCancel: () => void;
  readonly onReview: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { nextAction, controls } = view;
  const { forYou, pullRequestUrl } = nextAction;
  const detailClassName = forYou
    ? "text-xs text-warning-foreground"
    : "text-xs text-foreground-muted";
  const lead = mobileNextActionLead({ view, verifyCard, delivery });
  const settingsIsPrimary = lead === "settings";
  const resumeIsPrimary = lead === "resume";
  const secondary = [
    ...(nextAction.reviewThread !== null
      ? [
          {
            key: "review",
            icon: "magnifyingglass",
            label: gt`Review changes`,
            onPress: onReview,
          } as const,
        ]
      : []),
    ...(controls.resume && !resumeIsPrimary
      ? [
          {
            key: "resume",
            icon: "play",
            label: gt({ context: "verb, resume a delivery" })`Resume`,
            onPress: onResume,
          } as const,
        ]
      : []),
    ...(verifyCard !== null && !settingsIsPrimary
      ? [
          {
            key: "settings",
            icon: "gearshape",
            label: messages(FACTORY_VERIFY_SETTINGS_TEXT),
            onPress: onOpenSettings,
          } as const,
        ]
      : []),
    ...(controls.stop
      ? [
          {
            key: "stop",
            icon: "pause",
            label: gt`Stop after this stage`,
            onPress: onStop,
          } as const,
        ]
      : []),
  ];
  const { title } = nextAction;
  const detail =
    blockedDetail === null
      ? verifyCard === null
        ? nextAction.detail
        : (view.needsYou ?? nextAction.detail)
      : blockedDetail.text;
  const said =
    (!nextAction.titleRestatesStatus && title !== undefined) ||
    detail !== undefined ||
    verifyCard !== null ||
    view.summary !== undefined ||
    view.capacityNote !== undefined;
  return (
    <View className="gap-3">
      {/* The badge and its stage say what a delivery under way is doing; the card adds only what they do not. */}
      {said ? (
        <View
          accessibilityLabel={gt`What this delivery needs next`}
          className={
            forYou
              ? "gap-1 rounded-2xl bg-warning px-3.5 py-3"
              : "gap-1 rounded-2xl bg-grouped-card px-3.5 py-3"
          }
        >
          {nextAction.titleRestatesStatus || title === undefined ? null : (
            <Text
              className={
                forYou
                  ? "text-sm font-t3-medium text-warning-foreground"
                  : "text-sm font-t3-medium text-foreground"
              }
            >
              {title}
            </Text>
          )}
          {detail === undefined ? null : <Text className={detailClassName}>{detail}</Text>}
          {verifyCard === null || verifyCard.line === null ? null : (
            <Text className={detailClassName}>{verifyCard.line}</Text>
          )}
          <FactoryReviewBlockNotes delivery={delivery} />
          <DeliverySummary line={view.summary} className={detailClassName} />
          {view.capacityNote !== undefined ? (
            <Text className={detailClassName}>{view.capacityNote}</Text>
          ) : null}
        </View>
      ) : null}
      <FactoryMergeButton merge={merge} disabled={pending !== null} />
      {pullRequestUrl !== null ? (
        <Button
          fullWidth
          // A pull request that merges by itself, or that Merge above lands, asks nothing more of it.
          tone={view.mergesAutomatically || merge.offered ? "secondary" : "primary"}
          icon="arrow.up.right"
          label={gt`Open pull request`}
          onPress={() => void tryOpenExternalUrl(pullRequestUrl, "pull-request")}
        />
      ) : settingsIsPrimary ? (
        <Button
          fullWidth
          tone="primary"
          icon="gearshape"
          label={messages(FACTORY_VERIFY_SETTINGS_TEXT)}
          disabled={pending !== null}
          onPress={onOpenSettings}
        />
      ) : resumeIsPrimary ? (
        <Button
          fullWidth
          tone="primary"
          label={
            pending === "resume"
              ? gt`Resuming…`
              : gt({ context: "verb, resume a delivery" })`Resume`
          }
          loading={pending === "resume"}
          disabled={pending !== null}
          onPress={onResume}
        />
      ) : null}
      {secondary.length > 0 || cancelOffered ? (
        <ListSection>
          {secondary.map((action, index) => (
            <View
              key={action.key}
              className={index === 0 ? undefined : "border-t border-border-subtle"}
            >
              <ListActionRow
                icon={action.icon}
                label={action.label}
                loading={pending === action.key}
                disabled={pending !== null}
                onPress={action.onPress}
              />
            </View>
          ))}
          {cancelOffered ? (
            <View className={secondary.length === 0 ? undefined : "border-t border-border-subtle"}>
              <ListActionRow
                icon="xmark.circle.fill"
                tone="danger"
                label={gt`Cancel delivery`}
                loading={pending === "cancel"}
                disabled={pending !== null}
                onPress={onCancel}
              />
            </View>
          ) : null}
        </ListSection>
      ) : null}
    </View>
  );
}

/** A label and its value on one line of a grouped card. */
function FactLine({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <View className="flex-row justify-between gap-3">
      <Text className="text-sm text-foreground-muted">{label}</Text>
      <Text
        selectable
        className={
          mono
            ? "min-w-0 shrink text-right font-mono text-sm text-foreground"
            : "min-w-0 shrink text-right text-sm tabular-nums text-foreground"
        }
      >
        {value}
      </Text>
    </View>
  );
}

/**
 * The delivery's record behind one fold: timeline, evidence, allowances, facts and what each role
 * runs on, and for an ended delivery what stood in its next-action card.
 */
function DeliveryDetails({
  environmentId,
  view,
  step,
  open,
  onToggle,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly view: FactoryDeliveryView;
  /** What Resume does, when the card says only whether it can change anything. */
  readonly step: string | undefined;
  readonly open: boolean;
  readonly onToggle: (open: boolean) => void;
  readonly onOpenThread: (thread: FactoryThreadTarget) => void;
}) {
  const gt = useGT();
  const header = (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      className="min-h-11 flex-row items-center gap-2 px-1 active:opacity-70"
      onPress={() => onToggle(!open)}
    >
      <SymbolView
        name={open ? "chevron.down" : "chevron.right"}
        size={14}
        tintColorClassName="accent-chevron"
      />
      <Text className="text-sm font-t3-medium text-foreground-muted">
        {gt({ context: "heading of a delivery's folded record" })`Details`}
      </Text>
    </Pressable>
  );
  if (!open) return header;
  const { pullRequestUrl } = view.nextAction;
  return (
    <>
      {header}
      {view.detailsNotes.map((note) => (
        <Text key={note} className="px-1 text-xs text-foreground-muted">
          {note}
        </Text>
      ))}
      {step !== undefined ? (
        <Text className="px-1 text-xs text-foreground-muted">{step}</Text>
      ) : null}

      {view.ended && pullRequestUrl !== null ? (
        <Button
          fullWidth
          icon="arrow.up.right"
          label={gt`Open pull request`}
          onPress={() => void tryOpenExternalUrl(pullRequestUrl, "pull-request")}
        />
      ) : null}
      <DeliveryRecord environmentId={environmentId} view={view} onOpenThread={onOpenThread} />
    </>
  );
}

function DeliveryRecord({
  environmentId,
  view,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly view: FactoryDeliveryView;
  readonly onOpenThread: (thread: FactoryThreadTarget) => void;
}) {
  const gt = useGT();
  return (
    <>
      {view.history.length > 0 ? (
        <ListSection title={gt`Stage history`}>
          {view.history.map((row, index) => (
            <View
              key={row.key}
              className={index === 0 ? undefined : "border-t border-border-subtle"}
            >
              {row.kind === "verify" ? (
                <VerifyHistoryRow row={row} onOpenThread={onOpenThread} />
              ) : (
                <>
                  <ThreadRow
                    thread={row.thread}
                    label={gt`Open the thread of ${{ stage: row.title }}, ${{ outcome: row.outcome }}`}
                    onOpenThread={onOpenThread}
                  >
                    <HistoryLineText
                      title={row.title}
                      round={row.round !== null && row.round > 1 ? row.round : null}
                      outcome={row.outcome}
                      outcomeTone={row.outcomeTone}
                      detail={row.detail}
                      startedAt={row.startedAt}
                      duration={row.duration}
                      usage={row.usage}
                    />
                    <AttemptEvidence receipts={row.receipts} reviews={row.reviews} />
                  </ThreadRow>
                  {/* Keyed on whether it starts open, so a newer review folds this one again. */}
                  <HistoryReviewNotes key={`${row.notesOpen}`} row={row} />
                </>
              )}
            </View>
          ))}
        </ListSection>
      ) : null}
      {view.receipts.length > 0 || view.reviews.length > 0 ? (
        <ListSection title={gt`Receipts and reviews`}>
          <View className="gap-1 px-4 py-3">
            {view.receipts.map((receipt) => (
              <Text key={receipt.key} className="text-xs text-foreground">
                <T>
                  Verify: <Var>{receipt.text}</Var>
                </T>
              </Text>
            ))}
            {view.reviews.map((review) => (
              <ReviewEvidence key={review.key} review={review} />
            ))}
          </View>
        </ListSection>
      ) : null}
      <ListSection title={gt`Item and delivery`}>
        <View className="gap-1.5 px-4 py-3" accessibilityLabel={gt`Item facts`}>
          {view.facts.map((fact) => (
            <FactLine key={fact.key} label={fact.label} value={fact.value} />
          ))}
          {view.branch === undefined ? null : (
            <FactLine
              label={gt({ context: "git branch of a delivery" })`Branch`}
              value={view.branch}
              mono
            />
          )}
          {view.branchCleanup === undefined ? null : (
            <FactLine
              label={gt({ context: "what became of a delivery's git branch" })`Branch cleanup`}
              value={view.branchCleanup}
            />
          )}
        </View>
      </ListSection>
      {view.counters === null ? null : (
        <ListSection title={gt`Rounds used`} footer={view.counters.scope}>
          <View className="gap-1.5 px-4 py-3">
            {view.counters.lines.map((line) => (
              <FactLine key={line.key} label={line.label} value={line.text} />
            ))}
            {view.counters.attempts !== undefined ? (
              <FactLine label={gt`Attempts run`} value={String(view.counters.attempts)} />
            ) : null}
          </View>
        </ListSection>
      )}
      {view.usage === null ? null : (
        <ListSection title={gt`Token usage`}>
          <View className="gap-1.5 px-4 py-3">
            <FactLine label={gt`Tokens used`} value={view.usage.line} />
            {view.usage.peakContext === undefined ? null : (
              <FactLine label={gt`Highest context`} value={view.usage.peakContext} />
            )}
          </View>
        </ListSection>
      )}
      <DeliveryRoles environmentId={environmentId} deliveryId={view.deliveryId} />
    </>
  );
}

/** A row that opens its thread when it has one. */
function ThreadRow({
  thread,
  label,
  onOpenThread,
  children,
}: {
  readonly thread: FactoryThreadTarget | null;
  readonly label: string;
  readonly onOpenThread: (thread: FactoryThreadTarget) => void;
  readonly children: ReactNode;
}) {
  const content = (
    <View className="flex-row items-center gap-3 px-4 py-3">
      <View className="min-w-0 flex-1 gap-1">{children}</View>
      {thread !== null ? (
        <SymbolView name="chevron.right" size={16} tintColorClassName="accent-chevron" />
      ) : null}
    </View>
  );
  if (thread === null) return content;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      className="active:bg-row-hover"
      onPress={() => onOpenThread(thread)}
    >
      {content}
    </Pressable>
  );
}

/** One line of the stage history: what ran, how it went, how long it took and what it used. */
function HistoryLineText({
  title,
  round,
  outcome,
  outcomeTone,
  detail,
  startedAt,
  duration,
  usage,
}: {
  readonly title: string;
  readonly round: number | null;
  readonly outcome: string;
  readonly outcomeTone: FactoryOutcomeTone;
  readonly detail: string | undefined;
  readonly startedAt: string | undefined;
  readonly duration: string | undefined;
  readonly usage: string | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <>
      <Text className="text-base font-t3-medium text-foreground">
        {title}
        {round !== null ? (
          <Text className="text-sm font-sans text-foreground-muted">
            {" "}
            {gt`· Attempt ${{ round }}`}
          </Text>
        ) : null}
      </Text>
      <Text className={OUTCOME_CLASSES[outcomeTone]}>
        {outcome}
        {detail !== undefined ? (
          <Text className="font-sans text-foreground-muted"> · {detail}</Text>
        ) : null}
        {duration !== undefined ? (
          <Text className="font-sans text-foreground-tertiary"> · {duration}</Text>
        ) : startedAt !== undefined ? (
          <Text className="font-sans text-foreground-tertiary">
            {" "}
            {gt`· started ${{ time: formatRelativeTimeLabel(startedAt, messages) }}`}
          </Text>
        ) : null}
        {usage === undefined ? null : (
          <Text className="font-sans text-foreground-tertiary"> · {usage}</Text>
        )}
      </Text>
    </>
  );
}

function AttemptEvidence({
  receipts,
  reviews,
}: {
  readonly receipts: FactoryHistoryRow["receipts"];
  readonly reviews: ReadonlyArray<FactoryReviewLine>;
}) {
  return (
    <>
      {receipts.map((receipt) => (
        <Text key={receipt.key} className="text-xs text-foreground">
          <T>
            Verify: <Var>{receipt.text}</Var>
          </T>
        </Text>
      ))}
      {reviews.map((review) => (
        <ReviewEvidence key={review.key} review={review} />
      ))}
    </>
  );
}

/** Verify attempts and the repairs between them as one row, which opens to a row per attempt. */
function VerifyHistoryRow({
  row,
  onOpenThread,
}: {
  readonly row: FactoryHistoryRow;
  readonly onOpenThread: (thread: FactoryThreadTarget) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        className="flex-row items-center gap-3 px-4 py-3 active:bg-row-hover"
        onPress={() => setOpen(!open)}
      >
        <View className="min-w-0 flex-1 gap-1">
          <HistoryLineText
            title={row.title}
            round={null}
            outcome={row.outcome}
            outcomeTone={row.outcomeTone}
            detail={row.detail}
            startedAt={row.startedAt}
            duration={row.duration}
            usage={row.usage}
          />
        </View>
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={14}
          tintColorClassName="accent-chevron"
        />
      </Pressable>
      {open
        ? row.attempts.map((attempt) => (
            <View key={attempt.key} className="ps-4">
              <ThreadRow
                thread={attempt.thread}
                label={
                  attempt.round !== null
                    ? gt`Open the thread of ${{ stage: attempt.stage }}, attempt ${{ round: attempt.round }}, ${{ outcome: attempt.outcome }}`
                    : gt`Open the thread of ${{ stage: attempt.stage }}, ${{ outcome: attempt.outcome }}`
                }
                onOpenThread={onOpenThread}
              >
                <HistoryLineText
                  title={attempt.stage}
                  round={attempt.round}
                  outcome={attempt.outcome}
                  outcomeTone={attempt.outcomeTone}
                  detail={undefined}
                  startedAt={attempt.startedAt}
                  duration={attempt.duration}
                  usage={attempt.usage}
                />
                <AttemptEvidence receipts={attempt.receipts} reviews={attempt.reviews} />
              </ThreadRow>
            </View>
          ))
        : null}
    </>
  );
}

/** A review row's notes, folded except under the delivery's last review. */
function HistoryReviewNotes({ row }: { readonly row: FactoryHistoryRow }) {
  const gt = useGT();
  const [open, setOpen] = useState(row.notesOpen);
  const count = row.notes.length;
  const omitted =
    row.omitted !== undefined ? (
      <Text className="px-4 pb-3 text-xs text-foreground-muted">{row.omitted}</Text>
    ) : null;
  if (count === 0) return omitted;
  return (
    <View className="pb-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        className="min-h-11 flex-row items-center gap-2 px-4 active:opacity-70"
        onPress={() => setOpen(!open)}
      >
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={12}
          tintColorClassName="accent-chevron"
        />
        <Text className="text-xs font-t3-medium text-foreground-muted">
          {gt`${plural({ count }, { one: part`${{ count }} note`, other: part`${{ count }} notes` })}`}
        </Text>
      </Pressable>
      {open ? (
        <View className="gap-1 px-4">
          <FactoryReviewNotesList notes={row.notes} />
          {omitted}
        </View>
      ) : null}
    </View>
  );
}

/** A review's line and what it raised. Reviewer text is shown as plain text, never as markup. */
function ReviewEvidence({ review }: { readonly review: FactoryReviewLine }) {
  return (
    <View className="gap-0.5">
      <Text className="text-xs text-foreground">
        <T>
          Review: <Var>{review.text}</Var>
        </T>
      </Text>
      <FactoryReviewNotesList notes={review.notes} />
      {review.omitted !== undefined ? (
        <Text className="ps-3 text-xs text-foreground-muted">{review.omitted}</Text>
      ) : null}
    </View>
  );
}

/**
 * What each role of the delivery runs on, requested and as its provider reported it, folded until
 * asked for. It takes its own read of the one delivery on screen, since a listing does not carry
 * it; until that answers, and on a server from before it, this shows nothing.
 */
function DeliveryRoles({
  environmentId,
  deliveryId,
}: {
  readonly environmentId: EnvironmentId;
  readonly deliveryId: FactoryDeliveryId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const { data } = useEnvironmentQuery(
    factoryEnvironment.delivery({ environmentId, input: { deliveryId } }),
  );
  const execution = data === null ? null : factoryExecutionView(data, messages);
  if (execution === null) return null;
  return (
    <ListSection footer={open ? execution.note : undefined}>
      <ListActionRow
        icon={open ? "chevron.down" : "chevron.right"}
        label={gt`What each role runs on`}
        detail={
          open
            ? gt({ context: "action, collapses a list" })`Hide`
            : gt({ context: "action, expands a list" })`Show`
        }
        onPress={() => setOpen((shown) => !shown)}
      />
      {open
        ? execution.roles.map((role) => (
            <View key={role.key} className="border-t border-border-subtle">
              <ListRowLayout
                label={`${role.label} (${role.binding})`}
                description={[
                  role.reviewed ?? role.requested,
                  role.reviewed !== undefined
                    ? gt`Requested: ${{ requested: role.requested }}`
                    : null,
                  gt`Provider reported: ${{ acknowledged: role.acknowledged }}`,
                ]
                  .filter(Boolean)
                  .join("\n")}
              />
            </View>
          ))
        : null}
    </ListSection>
  );
}

/** The delivery's one line of facts; see the view's `summary`. */
function DeliverySummary({
  line,
  className = "text-xs text-foreground-muted",
}: {
  readonly line: string | undefined;
  readonly className?: string;
}) {
  return line === undefined ? null : (
    <Text selectable className={className}>
      {line}
    </Text>
  );
}
