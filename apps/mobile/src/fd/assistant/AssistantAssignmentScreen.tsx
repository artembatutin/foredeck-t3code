import { useAtomValue } from "@effect/atom-react";
import {
  ASSIGNMENT_ACTION_LABELS,
  ASSIGNMENT_CANCEL_TEXT,
  type AssignmentAction,
  assignmentActions,
  assignmentStatus,
  availableWorkerThread,
  briefProvenance,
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
import { msg, useGT, useMessages } from "gt-react-native";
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
import { m } from "../../i18n/messages";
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
import { missingRowState } from "./missingRow";
import { useAssistantOverview } from "./useAssistantOverview";

export type AssistantAssignmentParams = {
  readonly environmentId: EnvironmentId;
  readonly assignmentId: string;
};

const ACTION_FAILURES: Record<AssignmentAction, string> = {
  stop: msg("Could not stop this assignment. Check the connection and try again."),
  resume: msg("Could not resume this assignment. Check the connection and try again."),
  retry: msg("Could not retry this assignment. Check the connection and try again."),
  cancel: msg("Could not cancel this assignment. Check the connection and try again."),
};

/** One assignment the assistant started: what it needs next, its evidence and its controls. */
export function AssistantAssignmentScreen({ route }: StaticScreenProps<AssistantAssignmentParams>) {
  const { environmentId, assignmentId } = route.params;
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const openDetail = useOpenWorkspaceDetail();
  const connected = useWorkspaceEnvironments().some(
    (entry) => entry.environmentId === environmentId && entry.connectionState === "connected",
  );
  const overview = useAtomValue(assistantOverviewAtom(environmentId));
  const projectId =
    overview?.assignments.find((entry) => entry.assignmentId === assignmentId)?.projectId ?? null;
  const { failed, refreshing, refresh } = useAssistantOverview(environmentId, connected, projectId);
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
    const state = missingRowState({ overviewRead: overview !== null, connected, failed });
    const back = { actionLabel: gt`Back to the assistant`, onAction: () => navigation.goBack() };
    const missing = {
      notConnected: {
        title: gt`Not connected`,
        detail: gt`Reconnect to this environment to see this assignment.`,
        ...back,
      },
      failed: {
        title: gt`This assignment could not be read`,
        detail: gt`The assistant's status could not be read. Check the connection, then try again.`,
        actionLabel: gt`Try again`,
        onAction: refresh,
      },
      loading: {
        title: gt`Loading this assignment`,
        detail: gt`Reading the assistant's assignments.`,
        ...back,
      },
      notListed: {
        title: gt`This assignment is not listed`,
        detail: gt`It may have ended and been cleared. Go back to see the current assignments.`,
        ...back,
      },
    };
    return (
      <AssistantPage
        title={gt({ context: "page title, work the assistant started" })`Assignment`}
        refreshing={refreshing}
        onRefresh={refresh}
      >
        <EmptyState variant="plain" {...missing[state]} />
      </AssistantPage>
    );
  }

  const title = portfolioRowTitle(item, item.assignmentId);
  const row = factoryAssignmentRow(item, environmentId, messages);
  const status = assignmentStatus(item, row, messages);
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
        failure instanceof Error && failure.message.trim() !== ""
          ? m(msg`${{ message: failure.message }} Check the connection and try again.`)
          : m(ACTION_FAILURES[action]),
      );
    } else refresh();
    setBusy(null);
  };

  // Cancelling ends the assignment, and a delivery's family with it, so it asks first.
  const confirmCancel = () =>
    Dialog.alert(
      cancelDeliveryId !== null
        ? gt`Cancel the delivery of ${{ title }}?`
        : gt`Cancel ${{ title }}?`,
      cancelDeliveryId !== null
        ? m(FACTORY_CANCEL_TEXT[cancelFamily ?? "single"])
        : m(ASSIGNMENT_CANCEL_TEXT),
      [
        { text: gt`Keep it`, style: "cancel" },
        {
          text: cancelDeliveryId !== null ? gt`Cancel delivery` : gt`Cancel assignment`,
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
    ? gt`This device is not allowed to manage assignments on this environment.`
    : manager === null
      ? gt`Open the assistant's conversation on this environment to manage this assignment.`
      : undefined;

  return (
    <AssistantPage
      title={gt({ context: "page title, work the assistant started" })`Assignment`}
      refreshing={refreshing}
      onRefresh={refresh}
      footer={
        threadId !== null ? (
          <Button
            fullWidth
            tone="primary"
            icon="text.bubble"
            label={gt`Open thread`}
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
            <ListSection title={gt`What it needs next`}>
              <TextRows
                lines={[
                  ...(next !== null && (next.readyForReview || !next.forYou) ? [next.detail] : []),
                  ...row.reasons,
                  ...(next?.step === undefined ? [] : [next.step]),
                ]}
              />
            </ListSection>
          ) : null}

          {row.pendingActions.rows.length > 0 || row.pendingActions.note !== undefined ? (
            <ListSection title={gt`Waiting on a decision`} footer={row.pendingActions.note}>
              {row.pendingActions.rows.map((pending) => {
                const destination = factoryPendingActionDestination(pending, null);
                const description = [
                  pending.reason,
                  pending.provenance,
                  factoryPendingActionTarget(
                    pending,
                    {
                      project: projectName,
                      thread: threadName,
                    },
                    messages,
                  ),
                ].join("\n");
                return destination.type === "thread" ? (
                  <ListRow
                    key={pending.key}
                    label={pending.label}
                    description={description}
                    detail={gt`Open thread`}
                    onPress={() => openThread(destination.threadId)}
                  />
                ) : destination.type === "item" ? (
                  <ListRow
                    key={pending.key}
                    label={pending.label}
                    description={description}
                    detail={gt`Open in Work`}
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
            title={gt`Work item and delivery`}
            footer={
              [
                row.reviewed ? gt`Runs on what you reviewed.` : null,
                briefProvenance(item, messages),
              ]
                .filter((line) => line !== null)
                .join(" ") || undefined
            }
          >
            {row.facts.map((fact) => (
              <FactRow key={fact.key} label={fact.label} value={fact.value} />
            ))}
          </ListSection>

          {row.waits.length > 0 || row.notices.length > 0 ? (
            <ListSection title={gt`Waiting, nothing needed from you`}>
              <TextRows muted lines={[...row.waits, ...row.notices]} />
            </ListSection>
          ) : null}
        </>
      ) : item.notice.trim() !== "" || threadId === null ? (
        <ListSection title={gt({ context: "section title, how an assignment stands" })`Status`}>
          <TextRows
            lines={[
              ...(item.notice.trim() !== "" ? [item.notice] : []),
              ...(threadId === null ? [gt`Its worker conversation is not available here.`] : []),
            ]}
          />
        </ListSection>
      ) : null}

      {evidence.length > 0 ? (
        <ListSection title={gt`Evidence`}>
          <TextRows lines={evidence} />
        </ListSection>
      ) : null}

      {row !== null && (row.work !== null || row.pullRequestUrl !== null) ? (
        <ListSection title={gt({ context: "section title, links to open" })`Open`}>
          {row.work !== null && item.workItem !== undefined ? (
            <ListRow
              icon={{ ios: "checklist", android: "check" }}
              label={gt`Open in Work`}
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
            label={gt`Open Factory`}
            description={gt`Every active delivery`}
            onPress={() => navigation.navigate("FactoryList")}
          />
          {row.pullRequestUrl !== null ? (
            <ListRow
              icon="arrow.up.right"
              label={gt`Open pull request`}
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
        <ListSection
          title={gt({ context: "section title, controls of an assignment" })`Manage`}
          footer={controlsNote}
        >
          {actions.map((action) => (
            <ListActionRow
              key={action}
              tone={action === "cancel" ? "danger" : "default"}
              label={
                action === "cancel"
                  ? cancelDeliveryId !== null
                    ? gt`Cancel delivery`
                    : gt`Cancel assignment`
                  : messages(ASSIGNMENT_ACTION_LABELS[action])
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
