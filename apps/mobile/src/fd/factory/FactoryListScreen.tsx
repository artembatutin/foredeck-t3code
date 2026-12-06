import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  factoryFleetNotices,
  factoryNextStatusText,
  factoryOwnersMoveInProgress,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { LegendList } from "@legendapp/list/react-native";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useMemo } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { type MobileFleetRow, mobileFleetRows } from "./fleetList";
import { factoryEnvironment, factoryFleetAtom } from "./state";

/**
 * Every active delivery across the connected environments that serve Factory, those that need
 * you first; a Factory environment that is not connected is named instead. Each row opens its
 * item's Work item screen, whose Factory section shows the timeline and controls. It reads the
 * deliveries again when it comes into focus and on pull to refresh. Registered by the app's Stack.
 */
export function FactoryListScreen() {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const fleet = useAtomValue(factoryFleetAtom);
  const refresh = useAtomRefresh(factoryFleetAtom);
  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );
  const projects = useProjects();
  const environments = useWorkspaceEnvironments();
  const rows = useMemo(
    () => mobileFleetRows(fleet.environments, { projects, environments }, messages),
    [environments, fleet.environments, messages, projects],
  );
  const factoryEnvironmentIds = new Set(fleet.environments.map((entry) => entry.environmentId));
  const factoryProjects = projects.filter((project) =>
    factoryEnvironmentIds.has(project.environmentId),
  );
  const notices = factoryFleetNotices(
    fleet,
    new Map(environments.map((entry) => [entry.environmentId, entry.environmentLabel])),
    messages,
  );
  const bar = (
    <AppBar
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Factory is a product name
      title="Factory"
      onBack={() => navigation.goBack()}
      refresh={{ accessibilityLabel: gt`Refresh deliveries`, onPress: refresh }}
    />
  );

  if (fleet.environments.length === 0) {
    return (
      <View className="flex-1 bg-screen">
        {bar}
        <View className="flex-1 justify-center">
          <EmptyState
            variant="plain"
            title={notices.available ? gt`Factory is offline` : gt`Factory isn't available`}
            detail={
              notices.disconnected ??
              gt`Connect to a server that offers Factory to follow its deliveries here.`
            }
          />
        </View>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-screen">
      {bar}
      <LegendList
        renderScrollComponent={NativeScrollView}
        className="flex-1"
        contentContainerStyle={{ paddingBottom: 32 }}
        contentInsetAdjustmentBehavior="automatic"
        data={rows}
        // One item line with a reason measures about 106pt, without one about 86pt; a blocked
        // row's step adds up to two lines.
        estimatedItemSize={96}
        keyExtractor={(row) => row.key}
        recycleItems
        itemsAreEqual={sameRow}
        refreshControl={
          <RefreshControl refreshing={fleet.refreshing && rows.length > 0} onRefresh={refresh} />
        }
        ListHeaderComponent={
          <>
            {notices.failed !== null || notices.disconnected !== null ? (
              <View className="gap-2 px-4 pt-2 pb-3">
                {notices.failed !== null ? (
                  <ErrorBanner
                    message={gt`${{ failed: notices.failed }} Pull down to try again.`}
                  />
                ) : null}
                {notices.disconnected !== null ? <Notice message={notices.disconnected} /> : null}
              </View>
            ) : null}
            {factoryProjects.map((project) => (
              <NextStartNotice
                key={JSON.stringify([project.environmentId, project.id])}
                environmentId={project.environmentId}
                projectId={project.id}
                title={project.title}
                ownersMove={factoryOwnersMoveInProgress(
                  fleet.environments
                    .find((entry) => entry.environmentId === project.environmentId)
                    ?.deliveries?.filter((delivery) => delivery.projectId === project.id) ?? null,
                )}
              />
            ))}
          </>
        }
        ListEmptyComponent={
          fleet.loading ? (
            <View className="items-center py-12">
              <AppActivityIndicator
                colorClassName="accent-icon"
                accessibilityLabel={gt`Loading deliveries`}
              />
            </View>
          ) : (
            <EmptyState
              variant="plain"
              title={gt`No active deliveries`}
              detail={gt`Deliver an item from Work and its progress shows here.`}
              actionLabel={gt`Open Work`}
              onAction={() => navigation.navigate("WorkList", {})}
            />
          )
        }
        renderItem={({ item: row }) => (
          <FleetRow
            row={row}
            onPress={() => navigation.navigate(row.target.name, row.target.params)}
          />
        )}
      />
    </View>
  );
}

/** What a project that starts deliveries by itself is waiting for, after its last attempt. */
function NextStartNotice({
  environmentId,
  projectId,
  title,
  ownersMove,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
  /** Whether one of the project's deliveries in progress waits on its owner. */
  readonly ownersMove: boolean;
}) {
  const messages = useMessages();
  const project = { environmentId, input: { projectId } };
  const settings = useEnvironmentQuery(factoryEnvironment.settings(project));
  const nextStatus = useEnvironmentQuery(factoryEnvironment.nextStatus(project));
  if (settings.data?.pipeline.start !== "automatic") return null;
  const text = factoryNextStatusText(nextStatus.data, messages, ownersMove);
  if (text === null) return null;
  return (
    <View className="gap-0.5 px-4 pt-2 pb-1">
      <Text className="text-xs text-foreground-tertiary" numberOfLines={1}>
        {title}
      </Text>
      <Text selectable className="text-sm text-foreground-muted">
        {text}
      </Text>
    </View>
  );
}

function FleetRow({
  row,
  onPress,
}: {
  readonly row: MobileFleetRow;
  readonly onPress: () => void;
}) {
  const forYou = row.needsYou !== undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        row.item,
        row.project,
        row.nextAction,
        row.status,
        row.stage,
        row.needsYou,
        row.nextStep,
        row.facts,
        row.capacityNote,
      ]
        .filter(Boolean)
        .join(", ")}
      className="flex-row gap-3 px-4 active:bg-row-hover"
      onPress={onPress}
    >
      <View className="pt-2.5">
        <SymbolView
          name={forYou ? "exclamationmark.circle" : "circle.inset.filled"}
          size={20}
          tintColorClassName={forYou ? "accent-adaptive-amber-700-300" : "accent-primary-text"}
        />
      </View>
      <View className="min-w-0 flex-1 gap-1 border-b border-border-subtle py-2.5">
        <View className="flex-row items-center gap-1.5">
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
            {row.project}
            {row.stage !== undefined ? (
              <Text className="text-foreground-tertiary"> · {row.stage}</Text>
            ) : null}
          </Text>
          <Text
            className={
              forYou
                ? "text-2xs font-t3-medium text-adaptive-amber-700-300"
                : "text-2xs font-t3-medium text-foreground-muted"
            }
          >
            {row.status}
          </Text>
        </View>
        <Text className="text-base leading-5 font-t3-medium text-foreground" numberOfLines={2}>
          {row.item}
        </Text>
        <Text className="text-sm text-foreground-muted" numberOfLines={1}>
          {row.nextAction}
        </Text>
        {forYou ? (
          <Text className="text-sm text-adaptive-amber-700-300" numberOfLines={2}>
            {row.needsYou}
          </Text>
        ) : null}
        {row.nextStep !== undefined ? (
          <Text className="text-sm text-foreground-muted" numberOfLines={2}>
            {row.nextStep}
          </Text>
        ) : null}
        {row.facts.length > 0 ? (
          <Text className="text-xs text-foreground-tertiary" numberOfLines={1}>
            {row.facts}
          </Text>
        ) : null}
        {row.capacityNote !== undefined ? (
          <Text className="text-sm text-foreground-muted" numberOfLines={2}>
            {row.capacityNote}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const sameRow = (left: MobileFleetRow, right: MobileFleetRow) =>
  left.key === right.key &&
  left.project === right.project &&
  left.item === right.item &&
  left.nextAction === right.nextAction &&
  left.status === right.status &&
  left.stage === right.stage &&
  left.needsYou === right.needsYou &&
  left.nextStep === right.nextStep &&
  left.facts === right.facts &&
  left.capacityNote === right.capacityNote;
