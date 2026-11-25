import {
  assignmentStatus,
  factoryAssignmentRow,
  ideaAssignment,
  ideaStage,
  portfolioRowTitle,
} from "@t3tools/client-runtime/fd/assistant";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { useProjects } from "../../state/entities";
import { environmentServerConfigsAtom } from "../../state/server";
import { AssistantPage, StagePill, TonePill } from "./parts";
import { type AssistantEnvironment, useAssistantEnvironments, useAssistantThread } from "./state";
import { useAssistantOverview } from "./useAssistantOverview";
import { useOpenAssistant } from "./useOpenAssistant";

export type AssistantParams =
  | {
      readonly environmentId?: EnvironmentId;
      /** The project shown first; the page's own menu changes it from there. */
      readonly projectId?: ProjectId;
    }
  | undefined;

/**
 * The assistant of one project on one environment: its conversation, the ideas it saved and the
 * assignments it started. Registered by the app's Stack.
 */
export function AssistantScreen({ route }: StaticScreenProps<AssistantParams>) {
  const environments = useAssistantEnvironments();
  const [selected, setSelected] = useState(route.params?.environmentId ?? null);
  const environment =
    environments.find((entry) => entry.environmentId === selected) ??
    environments.find((entry) => entry.connected) ??
    environments[0];

  if (environment === undefined) {
    return (
      <AssistantPage title="Assistant">
        <EmptyState
          variant="plain"
          title="The assistant isn't available"
          detail="Connect to a server that offers Factory, from a device allowed to run agents on it, to talk goals through with the Project assistant."
        />
      </AssistantPage>
    );
  }
  return (
    <AssistantOverviewPage
      key={environment.environmentId}
      environment={environment}
      environments={environments}
      initialProjectId={route.params?.projectId ?? null}
      onSelect={setSelected}
    />
  );
}

function AssistantOverviewPage({
  environment,
  environments,
  initialProjectId,
  onSelect,
}: {
  environment: AssistantEnvironment;
  environments: ReadonlyArray<AssistantEnvironment>;
  initialProjectId: ProjectId | null;
  onSelect: (environmentId: EnvironmentId) => void;
}) {
  const navigation = useNavigation();
  const { environmentId, connected } = environment;
  const scratchRoot = useAtomValue(environmentServerConfigsAtom).get(
    environmentId,
  )?.scratchWorkspaceRoot;
  // Each project has its own assistant; a conversation without a project has none.
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      project.archivedAt == null &&
      !isScratchProject(project, scratchRoot),
  );
  const [selectedProjectId, setSelectedProjectId] = useState(initialProjectId);
  const project = projects.find((entry) => entry.id === selectedProjectId) ?? projects[0] ?? null;
  const projectId = project?.id ?? null;
  const thread = useAssistantThread(environmentId, projectId);
  const { overview, failed, refreshing, refresh } = useAssistantOverview(
    environmentId,
    connected,
    projectId,
  );
  const { open, pending, failure } = useOpenAssistant();
  const ideas = overview?.ideas.filter((idea) => idea.projectId === projectId) ?? [];
  const assignments = overview?.assignments.filter((item) => item.projectId === projectId) ?? [];

  return (
    <AssistantPage
      title="Assistant"
      subtitle={
        [project?.title, environments.length > 1 ? environment.label : null]
          .filter((part) => part != null)
          .join(" · ") || null
      }
      menus={[
        ...(projects.length > 1
          ? [
              {
                title: "Choose a project",
                icon: "folder" as const,
                items: projects.map((entry) => ({
                  id: entry.id,
                  title: entry.title,
                  selected: entry.id === projectId,
                  onPress: () => setSelectedProjectId(entry.id),
                })),
              },
            ]
          : []),
        ...(environments.length > 1
          ? [
              {
                title: "Choose an environment",
                icon: "server.rack" as const,
                items: environments.map((entry) => ({
                  id: entry.environmentId,
                  title: entry.label,
                  ...(entry.connected ? {} : { subtitle: "Not connected" }),
                  selected: entry.environmentId === environmentId,
                  onPress: () => onSelect(entry.environmentId),
                })),
              },
            ]
          : []),
      ]}
      refreshing={refreshing && overview !== null}
      onRefresh={refresh}
    >
      <View className="gap-3">
        <Text textRole="body" className="text-foreground-muted">
          {project
            ? `Talk a goal for ${project.title} through. Its assistant saves ideas, captures them in Work and hands them to Factory.`
            : "Add a project on this environment to use its assistant."}
        </Text>
        <Button
          fullWidth
          tone="primary"
          icon="text.bubble"
          label={
            pending ? "Opening conversation…" : thread ? "Open conversation" : "Start conversation"
          }
          loading={pending}
          disabled={projectId === null || (!connected && thread === null)}
          onPress={() => (projectId === null ? undefined : void open(environmentId, projectId))}
        />
        {failure ? <ErrorBanner message={failure.message} /> : null}
        {failure?.needsProvider ? (
          <ListSection>
            <ListRow
              icon="person.crop.circle"
              label="Open provider settings"
              description="Sign in a provider on this environment."
              onPress={() => navigation.navigate("SettingsProviderAccounts")}
            />
          </ListSection>
        ) : null}
      </View>

      {!connected ? (
        <Notice
          message={`Not connected to ${environment.label}. ${
            overview === null
              ? "Reconnect to see its ideas and assignments."
              : "This is what it last answered; reconnect to refresh it."
          }`}
        />
      ) : failed ? (
        <ListSection footer="Saved ideas and assignments are unchanged.">
          <ListActionRow
            icon="arrow.clockwise"
            label="Status unavailable"
            description="The assistant's status could not be read. Check the connection, then try again."
            loading={refreshing}
            onPress={refresh}
          />
        </ListSection>
      ) : null}

      {ideas.length > 0 ? (
        <ListSection title="Ideas" footer="An idea starts no worker until you review and start it.">
          {ideas.map((idea) => {
            const stage = ideaStage(idea, ideaAssignment(idea, assignments));
            return (
              <ListRow
                key={`${idea.projectId}:${idea.ideaId}`}
                label={portfolioRowTitle(idea, idea.ideaId)}
                meta={
                  <View className="flex-row flex-wrap items-center gap-2 pt-1">
                    <StagePill stage={stage} />
                    {idea.priority !== null ? (
                      <TonePill label={`Queue P${idea.priority}`} tone="neutral" />
                    ) : null}
                    {idea.authorized ? <TonePill label="Approved to start" tone="success" /> : null}
                  </View>
                }
                onPress={() =>
                  navigation.navigate("AssistantIdea", {
                    environmentId,
                    projectId: idea.projectId,
                    ideaId: idea.ideaId,
                  })
                }
              />
            );
          })}
        </ListSection>
      ) : null}

      {assignments.length > 0 ? (
        <ListSection title="Assignments">
          {assignments.map((item) => {
            const row = factoryAssignmentRow(item, environmentId);
            const status = assignmentStatus(item, row);
            const next = row?.nextAction ?? null;
            return (
              <ListRow
                key={item.assignmentId}
                label={portfolioRowTitle(item, item.assignmentId)}
                {...(next !== null && (next.readyForReview || !next.forYou)
                  ? { description: next.detail }
                  : {})}
                meta={
                  <View className="flex-row pt-1">
                    <TonePill label={status.label} tone={status.tone} />
                  </View>
                }
                onPress={() =>
                  navigation.navigate("AssistantAssignment", {
                    environmentId,
                    assignmentId: item.assignmentId,
                  })
                }
              />
            );
          })}
        </ListSection>
      ) : null}

      {overview !== null && ideas.length === 0 && assignments.length === 0 ? (
        <EmptyState
          variant="plain"
          title="No ideas or assignments yet"
          detail="Open the conversation and describe what you want done. Ideas the assistant saves and work it starts show here."
        />
      ) : null}
    </AssistantPage>
  );
}
