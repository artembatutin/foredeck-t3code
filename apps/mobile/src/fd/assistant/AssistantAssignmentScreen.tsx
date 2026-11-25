import { useAtomValue } from "@effect/atom-react";
import {
  ASSIGNMENT_ACTION_LABELS,
  ASSIGNMENT_CANCEL_TEXT,
  type AssignmentAction,
  assignmentActions,
  assignmentStatus,
  availableWorkerThread,
  factoryAssignmentRow,
  portfolioRowTitle,
} from "@t3tools/client-runtime/fd/assistant";
import {
  FACTORY_CANCEL_TEXT,
  factoryPendingActionDestination,
  factoryPendingActionTarget,
} from "@t3tools/client-runtime/fd/factory";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { useOpenWorkspaceDetail } from "../../features/layout/useOpenWorkspaceDetail";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects, useThreadShells } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { AssistantPage, FactRow, TextRows, TonePill } from "./parts";
import {
  assistantCommands,
  assistantOverviewAtom,
  useAssistantThread,
  useFactoryCancelFamily,
} from "./state";
import { useAssistantOverview } from "./useAssistantOverview";

export type AssistantAssignmentParams = {
  readonly environmentId: EnvironmentId;
  readonly assignmentId: string;
};

/** One assignment the assistant started: what it needs next, its evidence and its controls. */
export function AssistantAssignmentScreen({ route }: StaticScreenProps<AssistantAssignmentParams>) {
  const { environmentId, assignmentId } = route.params;
  const navigation = useNavigation();
  const openDetail = useOpenWorkspaceDetail();
  const connected = useWorkspaceEnvironments().some(
    (entry) => entry.environmentId === environmentId && entry.connectionState === "connected",
  );
  const overview = useAtomValue(assistantOverviewAtom(environmentId));
  const projectId =
    overview?.assignments.find((entry) => entry.assignmentId === assignmentId)?.projectId ?? null;
  const { refreshing, refresh } = useAssistantOverview(environmentId, connected, projectId);
  const projects = useProjects();
  const threads = useThreadShells();
  const manager = useAssistantThread(environmentId, projectId);
  const control = useAtomCommand(assistantCommands.controlAssignment, { reportFailure: false });
  const allowed = useAtomValue(assistantCommands.controlAssignment.permissionAtom(environmentId));
  const [busy, setBusy] = useState<AssignmentAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const item = overview?.assignments.find((entry) => entry.assignmentId === assignmentId);
  const actions = item === undefined ? [] : assignmentActions(item);
  const cancelDeliveryId =
    item?.executor === "factory" && actions.includes("cancel")
      ? (item.factory?.deliveryId ?? null)
      : null;
  const cancelFamily = useFactoryCancelFamily(environmentId, cancelDeliveryId);

  if (item === undefined) {
    return (
      <AssistantPage title="Assignment" refreshing={refreshing} onRefresh={refresh}>
        <EmptyState
          variant="plain"
          title={overview === null ? "Loading this assignment" : "This assignment is not listed"}
          detail={
            overview === null
              ? "Reading the assistant's assignments."
              : "It may have ended and been cleared. Go back to see the current assignments."
          }
          actionLabel="Back to the assistant"
          onAction={() => navigation.goBack()}
        />
      </AssistantPage>
    );
  }

  const title = portfolioRowTitle(item, item.assignmentId);
  const row = factoryAssignmentRow(item, environmentId);
  const status = assignmentStatus(item, row);
  const next = row?.nextAction ?? null;
  const threadId = availableWorkerThread(item, environmentId, threads);
  const evidence = [...new Set(item.evidence)];
  const projectName = (id: string) =>
    projects.find((project) => project.id === id && project.environmentId === environmentId)?.title;
  const threadName = (id: string) =>
    threads.find((thread) => thread.id === id && thread.environmentId === environmentId)?.title;
  const openThread = (id: NonNullable<typeof threadId>) =>
    openDetail({ name: "Thread", params: { environmentId, threadId: id } });

  const run = async (action: AssignmentAction) => {
    if (manager === null) return;
    setBusy(action);
    setError(null);
    const result = await control({
      environmentId,
      input: { assignmentId, managerThreadId: manager.id, action },
    });
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      setError(
        `${failure instanceof Error && failure.message.trim() !== "" ? failure.message : `Could not ${action} this assignment.`} Check the connection and try again.`,
      );
    } else refresh();
    setBusy(null);
  };

  // Cancelling ends the assignment, and a delivery's family with it, so it asks first.
  const confirmCancel = () =>
    Dialog.alert(
      `${cancelDeliveryId !== null ? "Cancel the delivery of" : "Cancel"} ${title}?`,
      cancelDeliveryId !== null
        ? FACTORY_CANCEL_TEXT[cancelFamily ?? "single"]
        : ASSIGNMENT_CANCEL_TEXT,
      [
        { text: "Keep it", style: "cancel" },
        {
          text: cancelDeliveryId !== null ? "Cancel delivery" : "Cancel assignment",
          style: "destructive",
          onPress: () => {
            // The row as it is now: it never cancels what replaced the one the alert opened for.
            const current = appAtomRegistry
              .get(assistantOverviewAtom(environmentId))
              ?.assignments.find((entry) => entry.assignmentId === assignmentId);
            if (current && assignmentActions(current).includes("cancel")) void run("cancel");
          },
        },
      ],
    );

  const controlsNote = !allowed
    ? "This device is not allowed to manage assignments on this environment."
    : manager === null
      ? "Open the assistant's conversation on this environment to manage this assignment."
      : undefined;

  return (
    <AssistantPage
      title="Assignment"
      refreshing={refreshing}
      onRefresh={refresh}
      footer={
        threadId !== null ? (
          <Button
            fullWidth
            tone="primary"
            icon="text.bubble"
            label="Open thread"
            onPress={() => openThread(threadId)}
          />
        ) : undefined
      }
    >
      <View className="gap-2">
        <Text selectable textRole="title" className="font-t3-bold text-foreground">
          {title}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {projectName(item.projectId) ?? item.projectId}
        </Text>
        <View className="flex-row">
          <TonePill label={status.label} tone={status.tone} />
        </View>
      </View>

      {error !== null ? <ErrorBanner message={error} /> : null}

      {row !== null ? (
        <>
          {(next !== null && (next.readyForReview || !next.forYou)) || row.reasons.length > 0 ? (
            <ListSection title="What it needs next">
              <TextRows
                lines={[
                  ...(next !== null && (next.readyForReview || !next.forYou) ? [next.detail] : []),
                  ...row.reasons,
                ]}
              />
            </ListSection>
          ) : null}

          {row.pendingActions.rows.length > 0 || row.pendingActions.note !== undefined ? (
            <ListSection title="Waiting on a decision" footer={row.pendingActions.note}>
              {row.pendingActions.rows.map((pending) => {
                const destination = factoryPendingActionDestination(pending, null);
                const description = [
                  pending.reason,
                  pending.provenance,
                  factoryPendingActionTarget(pending, {
                    project: projectName,
                    thread: threadName,
                  }),
                ].join("\n");
                return destination.type === "thread" ? (
                  <ListRow
                    key={pending.key}
                    label={pending.label}
                    description={description}
                    detail="Open thread"
                    onPress={() => openThread(destination.threadId)}
                  />
                ) : destination.type === "item" ? (
                  <ListRow
                    key={pending.key}
                    label={pending.label}
                    description={description}
                    detail="Open in Work"
                    onPress={() =>
                      navigation.navigate("WorkItem", {
                        environmentId,
                        projectId: pending.projectId,
                        sourceId: destination.item.sourceId,
                        itemId: destination.item.itemId,
                      })
                    }
                  />
                ) : (
                  <FactRow key={pending.key} label={pending.label} value={description} />
                );
              })}
            </ListSection>
          ) : null}

          <ListSection
            title="Work item and delivery"
            footer={row.reviewed ? "Runs on what you reviewed." : undefined}
          >
            {row.facts.map((fact) => (
              <FactRow key={fact.key} label={fact.label} value={fact.value} />
            ))}
          </ListSection>

          {row.waits.length > 0 || row.notices.length > 0 ? (
            <ListSection title="Waiting, nothing needed from you">
              <TextRows muted lines={[...row.waits, ...row.notices]} />
            </ListSection>
          ) : null}
        </>
      ) : item.notice.trim() !== "" || threadId === null ? (
        <ListSection title="Status">
          <TextRows
            lines={[
              ...(item.notice.trim() !== "" ? [item.notice] : []),
              ...(threadId === null ? ["Its worker conversation is not available here."] : []),
            ]}
          />
        </ListSection>
      ) : null}

      {evidence.length > 0 ? (
        <ListSection title="Evidence">
          <TextRows lines={evidence} />
        </ListSection>
      ) : null}

      {row !== null && (row.work !== null || row.pullRequestUrl !== null) ? (
        <ListSection title="Open">
          {row.work !== null && item.workItem !== undefined ? (
            <ListRow
              icon={{ ios: "checklist", android: "check" }}
              label="Open in Work"
              description={item.workItem.key ?? undefined}
              onPress={() =>
                item.workItem &&
                navigation.navigate("WorkItem", {
                  environmentId,
                  projectId: item.projectId,
                  sourceId: item.workItem.sourceId,
                  itemId: item.workItem.itemId,
                })
              }
            />
          ) : null}
          <ListRow
            icon={{ ios: "hammer", android: "construction" }}
            label="Open Factory"
            description="Every active delivery"
            onPress={() => navigation.navigate("FactoryList")}
          />
          {row.pullRequestUrl !== null ? (
            <ListRow
              icon="arrow.up.right"
              label="Open pull request"
              onPress={() => {
                if (row.pullRequestUrl !== null) {
                  void tryOpenExternalUrl(row.pullRequestUrl, "pull-request");
                }
              }}
            />
          ) : null}
        </ListSection>
      ) : null}

      {actions.length > 0 ? (
        <ListSection title="Manage" footer={controlsNote}>
          {actions.map((action) => (
            <ListActionRow
              key={action}
              tone={action === "cancel" ? "danger" : "default"}
              label={
                action === "cancel"
                  ? cancelDeliveryId !== null
                    ? "Cancel delivery"
                    : "Cancel assignment"
                  : ASSIGNMENT_ACTION_LABELS[action]
              }
              loading={busy === action}
              disabled={
                !allowed ||
                manager === null ||
                busy !== null ||
                (action === "cancel" && cancelDeliveryId !== null && cancelFamily === null)
              }
              onPress={() => (action === "cancel" ? confirmCancel() : void run(action))}
            />
          ))}
        </ListSection>
      ) : null}
    </AssistantPage>
  );
}
