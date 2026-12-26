import { T, Var, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import type { FactoryItemFact } from "@t3tools/client-runtime/fd/factory";
import { workItemLinkTarget } from "@t3tools/client-runtime/fd/work-management";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AssistantOverview } from "@t3tools/contracts/fd/assistant";
import { isProjectAssistantThread } from "@t3tools/shared/fd/assistant";
import {
  BriefcaseBusinessIcon,
  ArrowUpRightIcon,
  EllipsisIcon,
  LightbulbIcon,
  WifiOffIcon,
} from "lucide-react";
import { useProjects, useThreadShell, useQuietThreadShells } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { useStableCallback } from "~/hooks/useStableCallback";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import {
  ASSIGNMENT_ACTION_LABELS as ACTION_LABELS,
  ASSIGNMENT_CANCEL_TEXT,
  assignmentActions,
  assignmentStatus,
  availableWorkerThread,
  epochsMoved,
  factoryAssignmentRow,
  ideaAssignment,
  ideaCaptureRow,
  ideaFacts,
  type IdeaStage,
  ideaStage,
  OVERVIEW_CHANGE_SETTLE_MS,
  portfolioRowTitle,
  type AssignmentAction,
  type WorkItemTarget,
  briefProvenance,
} from "@t3tools/client-runtime/fd/assistant";
import { useFactoryCancelFamily, useOverviewEpochs } from "./assignmentReads";
import { readOverview, controlAssignment } from "./commands";
import { ReviewStartCard, type ReviewTarget } from "./ReviewStartCard";
import { PendingActionsList } from "../approvals";
import {
  CancelDeliveryDialog,
  FD_DIALOG_BUTTON_SIZE,
  FdDisclosureChevron,
  FdExternalLinkIcon,
  FdToneBadge,
  type FdTone,
} from "../list-rows";

type Assignment = AssistantOverview["assignments"][number];

export { OVERVIEW_CHANGE_SETTLE_MS };

const ASSIGNMENT_STATUS_TONE = {
  success: "success",
  error: "danger",
  warning: "attention",
  neutral: "neutral",
} as const satisfies Record<ReturnType<typeof assignmentStatus>["tone"], FdTone>;

const IDEA_STAGE_TONE = {
  discussion: "neutral",
  capturing: "neutral",
  captured: "neutral",
  unconfirmed: "attention",
  delivery: "active",
} as const satisfies Record<IdeaStage["stage"], FdTone>;

/** A row's facts, each labelled as itself. */
function ItemFacts({ facts }: { facts: ReadonlyArray<FactoryItemFact> }) {
  const gt = useGT();
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-2 text-xs" aria-label={gt`Item facts`}>
      {facts.map((fact) => (
        <div key={fact.key} className="contents">
          <dt className="text-muted-foreground">{fact.label}</dt>
          <dd>{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function PortfolioPopover({
  title,
  count,
  icon,
  children,
}: {
  title: string;
  count: number;
  icon: ReactNode;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button type="button" size="xs" variant="ghost" />}>
        {icon}
        {title}
        <span className="tabular-nums text-muted-foreground">{count}</span>
      </PopoverTrigger>
      <PopoverPopup width="lg" side="top" align="start" padding="compact">
        <div className="py-1">
          <PopoverTitle>{title}</PopoverTitle>
        </div>
        <div className="max-h-80 divide-y divide-border overflow-y-auto">
          {children(() => setOpen(false))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function AssignmentsPanel({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const messages = useMessages();
  const read = useAtomCommand(readOverview, { reportFailure: false });
  const control = useAtomCommand(controlAssignment);
  const allowed = useAtomValue(controlAssignment.permissionAtom(threadRef.environmentId));
  const projects = useProjects();
  const threads = useQuietThreadShells();
  const manager = useThreadShell(threadRef);
  const connected = useEnvironment(threadRef.environmentId)?.connection.phase === "connected";
  const completedRunId = manager?.latestRun?.completedAt == null ? null : manager.latestRun.runId;
  const navigate = useNavigate();
  const [loaded, setLoaded] = useState<{
    environmentId: ScopedThreadRef["environmentId"];
    snapshot: AssistantOverview;
  } | null>(null);
  const everything = loaded?.environmentId === threadRef.environmentId ? loaded.snapshot : null;
  // A project's assistant shows its own project; the overview read covers the environment.
  const ownProjectId =
    manager && isProjectAssistantThread(threadRef.threadId) ? manager.projectId : null;
  const snapshot =
    everything === null || ownProjectId === null
      ? everything
      : {
          ...everything,
          ideas: everything.ideas.filter((idea) => idea.projectId === ownProjectId),
          assignments: everything.assignments.filter((item) => item.projectId === ownProjectId),
        };
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<ReviewTarget | null>(null);
  // Held with its environment, so switching away never confirms one environment's cancel in another.
  const [cancelTarget, setCancelTarget] = useState<{
    environmentId: ScopedThreadRef["environmentId"];
    assignmentId: string;
  } | null>(null);
  // The current row, while it still offers cancel. Anything else closes the confirmation, so it never
  // cancels what replaced the row it was opened from.
  const confirmingCancel =
    cancelTarget?.environmentId === threadRef.environmentId
      ? (snapshot?.assignments.find(
          (item) =>
            item.assignmentId === cancelTarget.assignmentId &&
            assignmentActions(item).includes("cancel"),
        ) ?? null)
      : null;
  if (cancelTarget !== null && confirmingCancel === null) setCancelTarget(null);
  // Only the latest read started may land: an older one, or one for the environment shown before,
  // finishing last would otherwise put back what the newer read replaced.
  const latestRead = useRef(0);
  const refresh = useStableCallback(async () => {
    const environmentId = threadRef.environmentId;
    const request = ++latestRead.current;
    const result = await read({ environmentId, input: {} });
    if (request !== latestRead.current) return;
    setError(result._tag === "Failure");
    if (result._tag === "Success") setLoaded({ environmentId, snapshot: result.value });
  });
  const observed = useRef<{
    environmentId: ScopedThreadRef["environmentId"];
    threadId: ThreadId;
    connected: boolean;
    completedRunId: typeof completedRunId;
  } | null>(null);
  // Cached shells can mount before their connection. A completed assistant turn is the
  // milestone after its idea/capture tools have finished; streaming text does not trigger reads.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the server's overview when the connection, environment, thread or completed turn changes
  useEffect(() => {
    const previous = observed.current;
    observed.current = {
      environmentId: threadRef.environmentId,
      threadId: threadRef.threadId,
      connected,
      completedRunId,
    };
    if (!connected) {
      latestRead.current++;
      return;
    }
    if (
      previous === null ||
      !previous.connected ||
      previous.environmentId !== threadRef.environmentId ||
      previous.threadId !== threadRef.threadId ||
      (completedRunId !== null && completedRunId !== previous.completedRunId)
    )
      void refresh();
  }, [connected, completedRunId, refresh, threadRef.environmentId, threadRef.threadId]);
  useLiveRefresh(connected ? () => void refresh() : null, { key: threadRef.environmentId });
  const { factory: factoryEpoch, work: workEpoch } = useOverviewEpochs(threadRef.environmentId);
  const seenEpochs = useRef({
    environmentId: threadRef.environmentId,
    epochs: { factory: factoryEpoch, work: workEpoch },
  });
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Epochs are compared by value, so a re-render with the same numbers reads nothing.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules a settle timer that re-reads the overview after Factory or Work changes
  useEffect(() => {
    const previous = seenEpochs.current;
    const epochs = { factory: factoryEpoch, work: workEpoch };
    seenEpochs.current = { environmentId: threadRef.environmentId, epochs };
    if (previous.environmentId !== threadRef.environmentId) return;
    if (!epochsMoved(previous.epochs, epochs)) return;
    // A burst of moves, such as a delivery blocking and its Work item updating, reads once.
    if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null;
      void refresh();
    }, OVERVIEW_CHANGE_SETTLE_MS);
  }, [threadRef.environmentId, factoryEpoch, workEpoch, refresh]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- on teardown, invalidates the in-flight overview read and clears the pending settle timer
  useEffect(
    () => () => {
      observed.current = null;
      latestRead.current++;
      if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    },
    [],
  );
  const cancelDeliveryId =
    confirmingCancel?.executor === "factory"
      ? (confirmingCancel.factory?.deliveryId ?? null)
      : null;
  const cancelFamily = useFactoryCancelFamily(threadRef.environmentId, cancelDeliveryId);
  const cancelTitle = confirmingCancel
    ? portfolioRowTitle(confirmingCancel, confirmingCancel.assignmentId)
    : "";
  const confirmCancel = () => {
    if (confirmingCancel === null) return;
    const item = confirmingCancel;
    setCancelTarget(null);
    void runAction(item, "cancel");
  };
  const runAction = async (item: Assignment, action: AssignmentAction) => {
    setBusy(item.assignmentId);
    await control({
      environmentId: threadRef.environmentId,
      input: {
        assignmentId: item.assignmentId,
        managerThreadId: threadRef.threadId,
        action,
      },
    })
      // Show the new state now rather than at the next slow refresh.
      .then((result) => (result._tag === "Success" ? refresh() : undefined))
      .finally(() => setBusy(null));
  };
  const projectName = (id: string) =>
    projects.find((p) => p.id === id && p.environmentId === threadRef.environmentId)?.title ?? id;
  const work = snapshot?.assignments ?? [];
  const ideas = snapshot?.ideas ?? [];
  if (!ideas.length && !work.length && !error) return null;

  const openWorker = (threadId: ThreadId, close: () => void) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: threadRef.environmentId, threadId },
    });
    close();
  };
  const openWork = (target: WorkItemTarget, close: () => void) => {
    void navigate(target);
    close();
  };
  const workerThread = (item: Assignment | undefined) =>
    availableWorkerThread(item, threadRef.environmentId, threads);

  return (
    <section
      aria-label={gt`Ideas and assignments`}
      className="flex flex-wrap items-center gap-1 px-3 pt-2"
    >
      {ideas.length > 0 ? (
        <PortfolioPopover title={gt`Ideas`} count={ideas.length} icon={<LightbulbIcon />}>
          {(close) =>
            ideas.map((idea) => {
              const threadId = workerThread(ideaAssignment(idea, work));
              const capture = ideaCaptureRow(idea, threadRef.environmentId, messages);
              const facts = ideaFacts(idea, ideaAssignment(idea, work), messages);
              const stage = ideaStage(idea, ideaAssignment(idea, work), messages);
              const provenance = briefProvenance(idea, messages);
              const review = (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  aria-label={gt`Review and start: ${{ title: portfolioRowTitle(idea, idea.ideaId) }}`}
                  onClick={() => {
                    setReviewing({ projectId: idea.projectId, ideaId: idea.ideaId });
                    close();
                  }}
                >
                  <T context="verb, opens the review">Review</T>
                </Button>
              );
              const label = (
                <>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{portfolioRowTitle(idea, idea.ideaId)}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {projectName(idea.projectId)}
                    </p>
                  </div>
                  {idea.priority !== null ? (
                    <FdToneBadge tone="neutral">
                      <T>
                        Queue P<Var>{idea.priority}</Var>
                      </T>
                    </FdToneBadge>
                  ) : null}
                  <FdToneBadge tone={IDEA_STAGE_TONE[stage.stage]}>{stage.label}</FdToneBadge>
                </>
              );
              return threadId ? (
                <div key={`${idea.projectId}:${idea.ideaId}`} className="flex items-center gap-1">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-3 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    aria-label={gt`Open work for ${{ title: portfolioRowTitle(idea, idea.ideaId) }}`}
                    onClick={() => openWorker(threadId, close)}
                  >
                    {label}
                    <ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  </button>
                  {review}
                </div>
              ) : (
                <details key={`${idea.projectId}:${idea.ideaId}`} className="group/idea py-2">
                  <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                    <FdDisclosureChevron className="group-open/idea:rotate-90" />
                    {label}
                  </summary>
                  <div className="space-y-2 px-2 pb-1 text-sm">
                    {capture ? <p className="text-xs">{capture.text}</p> : null}
                    <p className="text-xs text-muted-foreground">{stage.detail}</p>
                    {idea.authorized ? (
                      <FdToneBadge tone="success">
                        <T>Approved to start</T>
                      </FdToneBadge>
                    ) : null}
                    {provenance !== null ? (
                      <p className="text-xs text-muted-foreground">{provenance}</p>
                    ) : null}
                    {idea.priorityReason ? (
                      <p className="text-xs text-muted-foreground">{idea.priorityReason}</p>
                    ) : null}
                    {facts ? <ItemFacts facts={facts} /> : null}
                    <div className="flex flex-wrap gap-1">
                      {review}
                      {capture?.work ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => openWork(capture.work!, close)}
                        >
                          <T>Open in Work</T>
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </details>
              );
            })
          }
        </PortfolioPopover>
      ) : null}
      {work.length > 0 ? (
        <PortfolioPopover
          title={gt`Assignments`}
          count={work.length}
          icon={<BriefcaseBusinessIcon />}
        >
          {(close) =>
            work.map((item) => {
              const threadId = workerThread(item);
              const title = portfolioRowTitle(item, item.assignmentId);
              const actions = assignmentActions(item);
              const row = factoryAssignmentRow(item, threadRef.environmentId, messages);
              // A delivery's own state, which reads true whatever the chat said while it ran.
              const next = row?.nextAction ?? null;
              const status = assignmentStatus(item, row, messages);
              const provenance = briefProvenance(item, messages);
              const label = (
                <>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{title}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {projectName(item.projectId)}
                    </p>
                  </div>
                  <FdToneBadge tone={ASSIGNMENT_STATUS_TONE[status.tone]}>
                    {status.label}
                  </FdToneBadge>
                </>
              );
              return (
                <div key={item.assignmentId} className="flex items-start gap-1 py-1">
                  {row ? (
                    <div className="min-w-0 flex-1 space-y-1 px-2 py-2 text-sm">
                      <div className="flex items-center gap-2">{label}</div>
                      {next !== null && (next.readyForReview || !next.forYou) ? (
                        <p className="text-xs text-muted-foreground">{next.detail}</p>
                      ) : null}
                      <ItemFacts facts={row.facts} />
                      {row.reviewed ? (
                        <p className="text-xs text-muted-foreground">
                          <T>Runs on what you reviewed.</T>
                        </p>
                      ) : null}
                      {provenance !== null ? (
                        <p className="text-xs text-muted-foreground">{provenance}</p>
                      ) : null}
                      <PendingActionsList
                        pending={row.pendingActions}
                        shownItem={null}
                        projectName={(id) =>
                          projects.find(
                            (project) =>
                              project.id === id &&
                              project.environmentId === threadRef.environmentId,
                          )?.title
                        }
                        threadName={(id) =>
                          threads.find(
                            (thread) =>
                              thread.id === id && thread.environmentId === threadRef.environmentId,
                          )?.title
                        }
                        onOpenThread={(id) => openWorker(id, close)}
                        onOpenItem={(ref, projectId) =>
                          openWork(
                            workItemLinkTarget({
                              environmentId: threadRef.environmentId,
                              projectId,
                              ref,
                            }),
                            close,
                          )
                        }
                      />
                      {row.reasons.map((reason) => (
                        <p key={reason} className="break-words">
                          {reason}
                        </p>
                      ))}
                      {next?.step !== undefined ? (
                        <p className="break-words text-xs text-muted-foreground">{next.step}</p>
                      ) : null}
                      {[...row.waits, ...row.notices].map((line) => (
                        <p key={line} className="break-words text-xs text-muted-foreground">
                          {line}
                        </p>
                      ))}
                      {[...new Set(item.evidence)].map((e) => (
                        <p key={e} className="break-words text-xs">
                          {e}
                        </p>
                      ))}
                      <div className="flex flex-wrap gap-1 pt-1">
                        {row.work ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => openWork(row.work!, close)}
                          >
                            <T>Open in Work</T>
                          </Button>
                        ) : null}
                        {threadId ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => openWorker(threadId, close)}
                          >
                            <T>Open thread</T>
                          </Button>
                        ) : null}
                        {row.pullRequestUrl ? (
                          <Button
                            size="xs"
                            variant="outline"
                            render={
                              <a href={row.pullRequestUrl} target="_blank" rel="noreferrer" />
                            }
                          >
                            <T>Pull request</T>
                            <FdExternalLinkIcon />
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ) : threadId ? (
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      aria-label={gt`Open work: ${{ title }}`}
                      onClick={() => openWorker(threadId, close)}
                    >
                      {label}
                      <ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    </button>
                  ) : (
                    <details className="group/work min-w-0 flex-1 py-2">
                      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                        <FdDisclosureChevron className="group-open/work:rotate-90" />
                        {label}
                      </summary>
                      <div className="space-y-2 px-2 pt-2 text-sm">
                        <p className="text-xs text-muted-foreground">
                          <T>Worker conversation unavailable.</T>
                        </p>
                        {item.notice ? <p>{item.notice}</p> : null}
                        {[...new Set(item.evidence)].map((e) => (
                          <p key={e} className="text-xs">
                            {e}
                          </p>
                        ))}
                      </div>
                    </details>
                  )}
                  {actions.length ? (
                    <div className="pt-2">
                      <Menu>
                        <MenuTrigger
                          render={
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt`Manage work: ${{ title }}`}
                            />
                          }
                        >
                          <EllipsisIcon />
                        </MenuTrigger>
                        <MenuPopup align="end">
                          {actions.map((action) => (
                            <MenuItem
                              key={action}
                              disabled={!allowed || busy !== null}
                              onClick={() => {
                                // Cancelling ends the assignment, and a delivery's family with it,
                                // so it asks first as Factory's own section does.
                                if (action === "cancel") {
                                  setCancelTarget({
                                    environmentId: threadRef.environmentId,
                                    assignmentId: item.assignmentId,
                                  });
                                  close();
                                  return;
                                }
                                return runAction(item, action);
                              }}
                            >
                              {messages(ACTION_LABELS[action])}
                            </MenuItem>
                          ))}
                        </MenuPopup>
                      </Menu>
                    </div>
                  ) : null}
                </div>
              );
            })
          }
        </PortfolioPopover>
      ) : null}
      <CancelDeliveryDialog
        open={confirmingCancel !== null && cancelDeliveryId !== null}
        onOpenChange={(open) => {
          if (!open) setCancelTarget(null);
        }}
        subject={cancelTitle}
        family={cancelFamily}
        disabled={!allowed || busy !== null}
        onConfirm={confirmCancel}
      />
      <AlertDialog
        open={confirmingCancel !== null && cancelDeliveryId === null}
        onOpenChange={(open) => {
          if (!open) setCancelTarget(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Cancel ${{ title: cancelTitle }}?`}</AlertDialogTitle>
            <AlertDialogDescription>{messages(ASSIGNMENT_CANCEL_TEXT)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button size={FD_DIALOG_BUTTON_SIZE} variant="outline" />}>
              <T>Keep it</T>
            </AlertDialogClose>
            <Button
              size={FD_DIALOG_BUTTON_SIZE}
              variant="destructive"
              disabled={!allowed || busy !== null}
              onClick={confirmCancel}
            >
              <T>Cancel assignment</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      {reviewing !== null ? (
        <ReviewStartCard
          environmentId={threadRef.environmentId}
          managerThreadId={threadRef.threadId}
          target={reviewing}
          onClose={() => setReviewing(null)}
          onStarted={() => void refresh()}
        />
      ) : null}
      {error ? (
        <Popover>
          <PopoverTrigger render={<Button type="button" size="xs" variant="ghost" />}>
            <WifiOffIcon />
            <T>Status unavailable</T>
          </PopoverTrigger>
          <PopoverPopup width="sm" side="top">
            <p className="text-sm" role="status">
              <T>Reconnect to refresh work status. Saved assignments are unchanged.</T>
            </p>
          </PopoverPopup>
        </Popover>
      ) : null}
    </section>
  );
}
