import { useAtomValue } from "@effect/atom-react";
import {
  availableWorkerThread,
  briefProvenance,
  ideaAssignment,
  ideaCaptureRow,
  ideaFacts,
  ideaStage,
  portfolioRowTitle,
} from "@t3tools/client-runtime/fd/assistant";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { useOpenWorkspaceDetail } from "../../features/layout/useOpenWorkspaceDetail";
import { useProject, useThreadShells } from "../../state/entities";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { AssistantPage, FactRow, StagePill, TextRows, TonePill } from "./parts";
import { ideaFooterState } from "./ideaFooter";
import { missingRowState } from "./missingRow";
import { assistantOverviewAtom, useAssistantThread } from "./state";
import { useAssistantOverview } from "./useAssistantOverview";
import { useOpenAssistant } from "./useOpenAssistant";

export type AssistantIdeaParams = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly ideaId: string;
};

/** One idea the assistant saved: how far it has come, and the way to review and start it. */
export function AssistantIdeaScreen({ route }: StaticScreenProps<AssistantIdeaParams>) {
  const { environmentId, projectId, ideaId } = route.params;
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const openDetail = useOpenWorkspaceDetail();
  const connected = useWorkspaceEnvironments().some(
    (entry) => entry.environmentId === environmentId && entry.connectionState === "connected",
  );
  const { failed, refreshing, refresh } = useAssistantOverview(environmentId, connected, projectId);
  const overview = useAtomValue(assistantOverviewAtom(environmentId));
  const project = useProject({ environmentId, projectId });
  const threads = useThreadShells();
  const manager = useAssistantThread(environmentId, projectId);
  const { open, pending, failure } = useOpenAssistant();
  const idea = overview?.ideas.find(
    (entry) => entry.projectId === projectId && entry.ideaId === ideaId,
  );

  if (idea === undefined) {
    const state = missingRowState({ overviewRead: overview !== null, connected, failed });
    const back = { actionLabel: gt`Back to the assistant`, onAction: () => navigation.goBack() };
    const missing = {
      notConnected: {
        title: gt`Not connected`,
        detail: gt`Reconnect to this environment to see this idea.`,
        ...back,
      },
      failed: {
        title: gt`This idea could not be read`,
        detail: gt`The assistant's status could not be read. Check the connection, then try again.`,
        actionLabel: gt`Try again`,
        onAction: refresh,
      },
      loading: {
        title: gt`Loading this idea`,
        detail: gt`Reading the assistant's ideas.`,
        ...back,
      },
      notListed: {
        title: gt`This idea is no longer listed`,
        detail: gt`The assistant may have removed or replaced it. Go back to see its current ideas.`,
        ...back,
      },
    };
    return (
      <AssistantPage
        title={gt({ context: "page title, an idea the assistant saved" })`Idea`}
        refreshing={refreshing}
        onRefresh={refresh}
      >
        <EmptyState variant="plain" {...missing[state]} />
      </AssistantPage>
    );
  }

  const assignment = ideaAssignment(idea, overview?.assignments ?? []);
  const stage = ideaStage(idea, assignment, messages);
  const provenance = briefProvenance(idea, messages);
  const capture = ideaCaptureRow(idea, environmentId, messages);
  const facts = ideaFacts(idea, assignment, messages);
  const workerThread = availableWorkerThread(assignment, environmentId, threads);
  const item = capture?.work ? (idea.capture?.item ?? null) : null;
  const title = portfolioRowTitle(idea, idea.ideaId);
  const footer = ideaFooterState({
    conversationOpen: manager !== null,
    connected,
    needsProvider: failure?.needsProvider ?? false,
  });

  return (
    <AssistantPage
      title={gt({ context: "page title, an idea the assistant saved" })`Idea`}
      refreshing={refreshing}
      onRefresh={refresh}
      footer={
        <>
          {footer.action === "review" ? (
            <Button
              fullWidth
              tone="primary"
              label={gt`Review and start`}
              disabled={footer.disabled}
              onPress={() =>
                navigation.navigate("AssistantReview", { environmentId, projectId, ideaId })
              }
            />
          ) : (
            <Button
              fullWidth
              tone="primary"
              icon="text.bubble"
              label={pending ? gt`Opening conversation…` : gt`Start conversation`}
              loading={pending}
              disabled={footer.disabled}
              onPress={() => void open(environmentId, projectId)}
            />
          )}
          {failure ? <ErrorBanner message={failure.message} /> : null}
          {footer.providerSettings ? (
            <ListSection>
              <ListRow
                icon="person.crop.circle"
                label={gt`Open provider settings`}
                description={gt`Sign in a provider on this environment.`}
                onPress={() => navigation.navigate("SettingsProviderAccounts")}
              />
            </ListSection>
          ) : null}
          {manager === null ? (
            <Text textRole="footnote" className="text-center text-foreground-muted">
              <T>Open the assistant's conversation on this environment to review this idea.</T>
            </Text>
          ) : null}
        </>
      }
    >
      <View className="gap-2">
        <Text selectable textRole="title" className="font-t3-bold text-foreground">
          {title}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {project?.title ?? projectId}
        </Text>
        <View className="flex-row flex-wrap items-center gap-2">
          <StagePill stage={stage} />
          {idea.priority !== null ? (
            <TonePill label={gt`Queue P${{ priority: idea.priority }}`} tone="neutral" />
          ) : null}
          {idea.authorized ? <TonePill label={gt`Approved to start`} tone="success" /> : null}
        </View>
      </View>

      <ListSection title={gt`Where it stands`}>
        <TextRows
          lines={[
            ...(capture ? [capture.text] : []),
            stage.detail,
            ...(idea.priorityReason ? [idea.priorityReason] : []),
            ...(provenance === null ? [] : [provenance]),
          ]}
        />
      </ListSection>

      {idea.goal.trim() !== "" && idea.goal !== title ? (
        <ListSection title={gt({ context: "work item field" })`Goal`}>
          <TextRows lines={[idea.goal]} />
        </ListSection>
      ) : null}

      {facts !== null && facts.length > 0 ? (
        <ListSection title={gt`Work item`}>
          {facts.map((fact) => (
            <FactRow key={fact.key} label={fact.label} value={fact.value} />
          ))}
        </ListSection>
      ) : null}

      {item !== null || workerThread !== null ? (
        <ListSection title={gt({ context: "section title, links to open" })`Open`}>
          {item !== null ? (
            <ListRow
              icon={{ ios: "checklist", android: "check" }}
              label={gt`Open in Work`}
              description={item.key ?? undefined}
              onPress={() =>
                navigation.navigate("WorkItem", {
                  environmentId,
                  projectId,
                  sourceId: item.sourceId,
                  itemId: item.itemId,
                })
              }
            />
          ) : null}
          {workerThread !== null ? (
            <ListRow
              icon="text.bubble"
              label={gt`Open worker thread`}
              onPress={() =>
                openDetail({ name: "Thread", params: { environmentId, threadId: workerThread } })
              }
            />
          ) : null}
        </ListSection>
      ) : null}
    </AssistantPage>
  );
}
