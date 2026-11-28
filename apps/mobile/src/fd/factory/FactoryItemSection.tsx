import { useAtomValue } from "@effect/atom-react";
import {
  FACTORY_CANCEL_TEXT,
  type FactoryDeliveryKind,
  type FactoryDeliveryView,
  factoryDetailsFold,
  type FactoryDetailsFold,
  factoryExecutionView,
  factoryParentDeliverable,
  type FactoryOutcomeTone,
  type FactoryReviewLine,
  type FactoryThreadTarget,
} from "@t3tools/client-runtime/fd/factory";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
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
import { relativeTime } from "../../lib/time";
import { useProjects, useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { SectionTitle } from "./Control";
import { FactoryPlanGate } from "./FactoryPlanGate";
import {
  factoryCommandError,
  type MobileCancelConfirmation,
  mobileCancelTarget,
  mobileFactoryItemSection,
  mobilePendingActionRows,
} from "./itemSection";
import { mobilePlanGate } from "./planGate";
import { factoryEnvironment } from "./state";
import {
  type FactoryStartFailure,
  useFactoryDeliverState,
  useFactoryStart,
} from "./useFactoryDeliver";

interface FactoryItemSectionProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: Pick<WorkItemSummary, "ref" | "key"> &
    Partial<Pick<WorkItemSummary, "status" | "nativeStatus" | "assignee">>;
}

/**
 * The Work item screen's Factory section: the item's current delivery, or Deliver where the item
 * has none open. A delivery's record sits in one Details fold, and an ended delivery is one line
 * above it. Renders nothing on a server without Factory. Registered with the Work item
 * screen by the app's Stack.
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

type Action = "stop" | "resume" | "cancel" | FactoryDeliveryKind;

const OUTCOME_CLASSES: Record<FactoryOutcomeTone, string> = {
  success: "text-sm font-t3-medium text-adaptive-emerald-600-400",
  error: "text-sm font-t3-medium text-danger-foreground",
  warning: "text-sm font-t3-medium text-adaptive-amber-700-300",
  active: "text-sm font-t3-medium text-primary-text",
  neutral: "text-sm text-foreground-muted",
};

function ItemSection({ environmentId, projectId, item }: FactoryItemSectionProps) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const openDetail = useOpenWorkspaceDetail();
  const projects = useProjects();
  const threads = useThreadShells();
  const target = { environmentId, projectId, itemRef: item.ref };
  const { destination, connectionState, deliveriesQuery } = useFactoryDeliverState(target);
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

  const { deliveries, started } = destination;
  const section = mobileFactoryItemSection(
    {
      environmentId,
      itemRef: item.ref,
      supported: destination.supported,
      connectionState,
      deliveries,
      started,
      permitted,
      startPermitted: destination.startPermitted,
      ...(item.status === undefined ||
      item.nativeStatus === undefined ||
      item.assignee === undefined
        ? {}
        : {
            item: { status: item.status, nativeStatus: item.nativeStatus, assignee: item.assignee },
          }),
    },
    messages,
  );
  const view = section?.delivery ?? null;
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

  if (!destination.supported) return null;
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
            message={gt("Couldn't read Factory deliveries: {error}", {
              error: deliveriesQuery.error,
            })}
          />
          <Button label={gt("Try again")} onPress={refreshDeliveries} />
        </View>
      );
    }
    return deliveries === null ? (
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Factory is a product name
      <View className="gap-2" accessibilityLabel="Factory">
        <SectionTitle>
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- Factory is a product name */}
          Factory
        </SectionTitle>
        <View className="flex-row items-center gap-3 px-1 py-2">
          <AppActivityIndicator
            colorClassName="accent-icon"
            accessibilityLabel={gt("Loading Factory deliveries")}
          />
          <Text className="text-sm text-foreground-muted">
            <T>Loading deliveries…</T>
          </Text>
        </View>
      </View>
    ) : null;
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

  const deliver = async (kind: FactoryDeliveryKind) => {
    setPending(kind);
    setError(null);
    setStartFailure(null);
    const failure = await start(target, kind);
    setPending(null);
    setStartFailure(failure);
  };

  // The alert says what cancelling ends for the delivery's family, and the press acts only while
  // the delivery is still of that family.
  const confirmCancel = (openedFor: MobileCancelConfirmation) => {
    Alert.alert(
      gt("Cancel the delivery of {item}?", { item: item.key }),
      messages(FACTORY_CANCEL_TEXT[openedFor.family]),
      [
        { text: gt("Keep it"), style: "cancel" },
        {
          text: gt("Cancel delivery"),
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

  const parentOffered =
    section.deliver &&
    factoryParentDeliverable({ ...destination, environmentId, itemRef: item.ref });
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
              {view.ended ? (
                <Text className="min-w-0 shrink text-xs text-foreground-muted">
                  {view.nextAction.detail}
                </Text>
              ) : null}
            </>
          )
        }
      >
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- Factory is a product name */}
        Factory
      </SectionTitle>
      {deliveriesQuery.error !== null ? (
        <ErrorBanner
          message={gt("Couldn't refresh Factory deliveries: {error}", {
            error: deliveriesQuery.error,
          })}
        />
      ) : null}
      {view !== null && !view.ended ? (
        <NextAction
          view={view}
          pending={pending}
          onResume={() => void run("resume", () => resume(control(view.deliveryId)))}
          onStop={() => void run("stop", () => stop(control(view.deliveryId)))}
          onCancel={() => confirmCancel({ deliveryId: view.deliveryId, family: view.family })}
          onReview={() => {
            const thread = view.nextAction.reviewThread;
            if (thread !== null) navigation.navigate("ThreadReview", thread);
          }}
        />
      ) : null}
      {section.deliver ? (
        <ListSection
          footer={
            view === null
              ? gt(
                  "Factory plans, writes, verifies and reviews the change on its own branch, then opens a pull request for you.",
                )
              : undefined
          }
        >
          <ListActionRow
            icon="hammer"
            label={
              view === null
                ? gt("Deliver", { $context: "verb, start a Factory delivery of this item" })
                : gt("Deliver again")
            }
            description={gt("Factory delivers this item on its own.")}
            loading={pending === "single"}
            disabled={pending !== null}
            onPress={() => void deliver("single")}
          />
          {parentOffered ? (
            <View className="border-t border-border-subtle">
              <ListActionRow
                icon="flowchart"
                label={gt("Deliver as parent")}
                description={gt("Factory plans child items first.")}
                loading={pending === "parent"}
                disabled={pending !== null}
                onPress={() => void deliver("parent")}
              />
            </View>
          ) : null}
        </ListSection>
      ) : null}
      {startFailure !== null ? (
        <>
          <ErrorBanner message={startFailure.message} />
          {startFailure.notConfigured ? (
            <Button
              label={gt("Open Factory settings")}
              icon="gearshape"
              onPress={() => navigation.navigate("FactorySettings", { environmentId, projectId })}
            />
          ) : null}
        </>
      ) : null}
      {error !== null ? <ErrorBanner message={error} /> : null}
      {view !== null &&
      (view.pendingActions.rows.length > 0 || view.pendingActions.note !== undefined) ? (
        <ListSection title={gt("Pending actions")} footer={view.pendingActions.note}>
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
  pending,
  onResume,
  onStop,
  onCancel,
  onReview,
}: {
  readonly view: FactoryDeliveryView;
  readonly pending: Action | null;
  readonly onResume: () => void;
  readonly onStop: () => void;
  readonly onCancel: () => void;
  readonly onReview: () => void;
}) {
  const gt = useGT();
  const { nextAction, controls } = view;
  const { forYou, pullRequestUrl } = nextAction;
  const detailClassName = forYou
    ? "text-xs text-warning-foreground"
    : "text-xs text-foreground-muted";
  // One primary action: the pull request once there is one, else resuming what waits on you.
  const resumeIsPrimary = pullRequestUrl === null && controls.resume && forYou;
  const secondary = [
    ...(nextAction.reviewThread !== null
      ? [
          {
            key: "review",
            icon: "magnifyingglass",
            label: gt("Review changes"),
            onPress: onReview,
          } as const,
        ]
      : []),
    ...(controls.resume && !resumeIsPrimary
      ? [
          {
            key: "resume",
            icon: "play",
            label: gt("Resume", { $context: "verb, resume a delivery" }),
            onPress: onResume,
          } as const,
        ]
      : []),
    ...(controls.stop
      ? [
          {
            key: "stop",
            icon: "pause",
            label: gt("Stop after this step"),
            onPress: onStop,
          } as const,
        ]
      : []),
  ];
  return (
    <View className="gap-3">
      <View
        accessibilityLabel={gt("What this delivery needs next")}
        className={
          forYou
            ? "gap-1 rounded-2xl bg-warning px-3.5 py-3"
            : "gap-1 rounded-2xl bg-grouped-card px-3.5 py-3"
        }
      >
        {nextAction.titleRestatesStatus ? null : (
          <Text
            className={
              forYou
                ? "text-sm font-t3-medium text-warning-foreground"
                : "text-sm font-t3-medium text-foreground"
            }
          >
            {nextAction.title}
          </Text>
        )}
        <Text className={detailClassName}>{nextAction.detail}</Text>
        {nextAction.evidence !== null ? (
          <>
            <Text selectable className={detailClassName}>
              <T>
                Verified commit: <Var>{nextAction.evidence.verifiedCommit}</Var>
              </T>
            </Text>
            <Text className={detailClassName}>
              <T>
                Verify: <Var>{nextAction.evidence.verify}</Var>
              </T>
            </Text>
            <Text className={detailClassName}>
              <T>
                Independent review: <Var>{nextAction.evidence.review}</Var>
              </T>
            </Text>
          </>
        ) : null}
        {view.controlsNote !== undefined ? (
          <Text className={detailClassName}>{view.controlsNote}</Text>
        ) : null}
        {view.capacityNote !== undefined ? (
          <Text className={detailClassName}>{view.capacityNote}</Text>
        ) : null}
      </View>
      {pullRequestUrl !== null ? (
        <Button
          fullWidth
          tone="primary"
          icon="arrow.up.right"
          label={gt("Open pull request")}
          onPress={() => void tryOpenExternalUrl(pullRequestUrl, "pull-request")}
        />
      ) : resumeIsPrimary ? (
        <Button
          fullWidth
          tone="primary"
          label={
            pending === "resume"
              ? gt("Resuming…")
              : gt("Resume", { $context: "verb, resume a delivery" })
          }
          loading={pending === "resume"}
          disabled={pending !== null}
          onPress={onResume}
        />
      ) : null}
      {secondary.length > 0 || controls.cancel ? (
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
          {controls.cancel ? (
            <View className={secondary.length === 0 ? undefined : "border-t border-border-subtle"}>
              <ListActionRow
                icon="xmark.circle.fill"
                tone="danger"
                label={gt("Cancel delivery")}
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
  open,
  onToggle,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly view: FactoryDeliveryView;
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
        {gt("Details", { $context: "heading of a delivery's folded record" })}
      </Text>
    </Pressable>
  );
  if (!open) return header;
  const { pullRequestUrl } = view.nextAction;
  return (
    <>
      {header}
      {view.ended && view.controlsNote !== undefined ? (
        <Text className="px-1 text-xs text-foreground-muted">{view.controlsNote}</Text>
      ) : null}
      {view.ended && pullRequestUrl !== null ? (
        <Button
          fullWidth
          icon="arrow.up.right"
          label={gt("Open pull request")}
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
  const messages = useMessages();
  return (
    <>
      {view.timeline.length > 0 ? (
        <ListSection title={gt("Timeline")}>
          {view.timeline.map(({ thread, ...row }, index) => {
            const body = (
              <View className="min-w-0 flex-1 gap-1">
                <Text className="text-base font-t3-medium text-foreground">
                  {row.stage}
                  {row.round !== null ? (
                    <Text className="text-sm font-sans text-foreground-muted">
                      {" "}
                      {gt("· Attempt {round}", { round: row.round })}
                    </Text>
                  ) : null}
                </Text>
                <Text className={OUTCOME_CLASSES[row.outcomeTone]}>
                  {row.outcome}
                  {row.startedAt !== undefined ? (
                    <Text className="font-sans text-foreground-tertiary">
                      {" "}
                      {gt("· started {time} ago", {
                        time: relativeTime(row.startedAt, undefined, messages),
                      })}
                    </Text>
                  ) : null}
                </Text>
                {row.receipts.map((receipt) => (
                  <Text key={receipt.key} className="text-xs text-foreground">
                    <T>
                      Verify: <Var>{receipt.text}</Var>
                    </T>
                  </Text>
                ))}
                {row.reviews.map((review) => (
                  <ReviewEvidence key={review.key} review={review} />
                ))}
              </View>
            );
            const content = (
              <View className="flex-row items-center gap-3 px-4 py-3">
                {body}
                {thread !== null ? (
                  <SymbolView name="chevron.right" size={16} tintColorClassName="accent-chevron" />
                ) : null}
              </View>
            );
            return (
              <View
                key={row.key}
                className={index === 0 ? undefined : "border-t border-border-subtle"}
              >
                {thread !== null ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      row.round !== null
                        ? gt("Open the thread of {stage}, attempt {round}, {outcome}", {
                            stage: row.stage,
                            round: row.round,
                            outcome: row.outcome,
                          })
                        : gt("Open the thread of {stage}, {outcome}", {
                            stage: row.stage,
                            outcome: row.outcome,
                          })
                    }
                    className="active:bg-row-hover"
                    onPress={() => onOpenThread(thread)}
                  >
                    {content}
                  </Pressable>
                ) : (
                  content
                )}
              </View>
            );
          })}
        </ListSection>
      ) : null}
      {view.receipts.length > 0 || view.reviews.length > 0 ? (
        <ListSection title={gt("Receipts and reviews")}>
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
      <ListSection title={gt("Item and delivery")}>
        <View className="gap-1.5 px-4 py-3" accessibilityLabel={gt("Item facts")}>
          {view.facts.map((fact) => (
            <FactLine key={fact.key} label={fact.label} value={fact.value} />
          ))}
          {view.branch === undefined ? null : (
            <FactLine
              label={gt("Branch", { $context: "git branch of a delivery" })}
              value={view.branch}
              mono
            />
          )}
        </View>
      </ListSection>
      <ListSection title={gt("Allowances")} footer={view.counters.scope}>
        <View className="gap-1.5 px-4 py-3">
          {view.counters.lines.map((line) => (
            <FactLine key={line.key} label={line.label} value={line.text} />
          ))}
          {view.counters.attempts !== undefined ? (
            <FactLine label={gt("Attempts run")} value={`${view.counters.attempts}`} />
          ) : null}
        </View>
      </ListSection>
      <DeliveryRoles environmentId={environmentId} deliveryId={view.deliveryId} />
    </>
  );
}

/** A review's line and what it raised. Reviewer text is shown as plain text, never as markup. */
function ReviewEvidence({ review }: { readonly review: FactoryReviewLine }) {
  const gt = useGT();
  return (
    <View className="gap-0.5">
      <Text className="text-xs text-foreground">
        <T>
          Review: <Var>{review.text}</Var>
        </T>
      </Text>
      {review.notes.map((note) => (
        <View key={note.key} className="ps-3">
          <Text className="text-xs font-t3-medium text-foreground">
            {note.label}
            {note.required ? ` · ${gt("Required", { $context: "review note severity" })}` : ""}
            {note.blocking ? ` · ${gt("Blocking", { $context: "review note severity" })}` : ""}
            {note.location !== undefined ? ` ${note.location}` : ""}
          </Text>
          <Text selectable className="text-xs text-foreground">
            {note.detail}
          </Text>
        </View>
      ))}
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
        label={gt("What each role runs on")}
        detail={
          open
            ? gt("Hide", { $context: "action, collapses a list" })
            : gt("Show", { $context: "action, expands a list" })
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
                    ? gt("Requested: {requested}", { requested: role.requested })
                    : null,
                  gt("Provider reported: {acknowledged}", { acknowledged: role.acknowledged }),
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
