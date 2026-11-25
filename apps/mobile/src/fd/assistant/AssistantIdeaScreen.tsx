import { useAtomValue } from "@effect/atom-react";
import {
  availableWorkerThread,
  ideaAssignment,
  ideaCaptureRow,
  ideaFacts,
  ideaStage,
  portfolioRowTitle,
} from "@t3tools/client-runtime/fd/assistant";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { useOpenWorkspaceDetail } from "../../features/layout/useOpenWorkspaceDetail";
import { useProject, useThreadShells } from "../../state/entities";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { AssistantPage, FactRow, StagePill, TextRows, TonePill } from "./parts";
import { assistantOverviewAtom, useAssistantThread } from "./state";
import { useAssistantOverview } from "./useAssistantOverview";

export type AssistantIdeaParams = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly ideaId: string;
};

/** One idea the assistant saved: how far it has come, and the way to review and start it. */
export function AssistantIdeaScreen({ route }: StaticScreenProps<AssistantIdeaParams>) {
  const { environmentId, projectId, ideaId } = route.params;
  const navigation = useNavigation();
  const openDetail = useOpenWorkspaceDetail();
  const connected = useWorkspaceEnvironments().some(
    (entry) => entry.environmentId === environmentId && entry.connectionState === "connected",
  );
  const { refreshing, refresh } = useAssistantOverview(environmentId, connected, projectId);
  const overview = useAtomValue(assistantOverviewAtom(environmentId));
  const project = useProject({ environmentId, projectId });
  const threads = useThreadShells();
  const manager = useAssistantThread(environmentId, projectId);
  const idea = overview?.ideas.find(
    (entry) => entry.projectId === projectId && entry.ideaId === ideaId,
  );

  if (idea === undefined) {
    return (
      <AssistantPage title="Idea" refreshing={refreshing} onRefresh={refresh}>
        <EmptyState
          variant="plain"
          title={overview === null ? "Loading this idea" : "This idea is no longer listed"}
          detail={
            overview === null
              ? "Reading the assistant's ideas."
              : "The assistant may have removed or replaced it. Go back to see its current ideas."
          }
          actionLabel="Back to the assistant"
          onAction={() => navigation.goBack()}
        />
      </AssistantPage>
    );
  }

  const assignment = ideaAssignment(idea, overview?.assignments ?? []);
  const stage = ideaStage(idea, assignment);
  const capture = ideaCaptureRow(idea, environmentId);
  const facts = ideaFacts(idea, assignment);
  const workerThread = availableWorkerThread(assignment, environmentId, threads);
  const item = capture?.work ? (idea.capture?.item ?? null) : null;
  const title = portfolioRowTitle(idea, idea.ideaId);

  return (
    <AssistantPage
      title="Idea"
      refreshing={refreshing}
      onRefresh={refresh}
      footer={
        <>
          <Button
            fullWidth
            tone="primary"
            label="Review and start"
            disabled={manager === null}
            onPress={() =>
              navigation.navigate("AssistantReview", { environmentId, projectId, ideaId })
            }
          />
          {manager === null ? (
            <Text textRole="footnote" className="text-center text-foreground-muted">
              Open the assistant's conversation on this environment to review this idea.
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
            <TonePill label={`Queue P${idea.priority}`} tone="neutral" />
          ) : null}
          {idea.authorized ? <TonePill label="Approved to start" tone="success" /> : null}
        </View>
      </View>

      <ListSection title="Where it stands">
        <TextRows
          lines={[
            ...(capture ? [capture.text] : []),
            stage.detail,
            ...(idea.priorityReason ? [idea.priorityReason] : []),
          ]}
        />
      </ListSection>

      {idea.goal.trim() !== "" && idea.goal !== title ? (
        <ListSection title="Goal">
          <TextRows lines={[idea.goal]} />
        </ListSection>
      ) : null}

      {facts !== null && facts.length > 0 ? (
        <ListSection title="Work item">
          {facts.map((fact) => (
            <FactRow key={fact.key} label={fact.label} value={fact.value} />
          ))}
        </ListSection>
      ) : null}

      {item !== null || workerThread !== null ? (
        <ListSection title="Open">
          {item !== null ? (
            <ListRow
              icon={{ ios: "checklist", android: "check" }}
              label="Open in Work"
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
              label="Open worker thread"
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
