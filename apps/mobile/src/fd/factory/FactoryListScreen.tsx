import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  factoryFleetNotices,
  factoryIdleReason,
  type FactorySummaryPart,
} from "@t3tools/client-runtime/fd/factory";
import type { WorkUndoToast } from "@t3tools/client-runtime/fd/work-management";
import { LegendList } from "@legendapp/list/react-native";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { useNowMinuteMs } from "../../lib/clock";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useProjects } from "../../state/entities";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useReadableWorkEnvironments } from "../work-management";
import { FactoryFleetRow } from "./FactoryFleetRow";
import { FactoryUpNext, FactoryUpNextNotice } from "./FactoryUpNext";
import { type MobileFleetListItem, type MobileFleetRow, mobileFleetList } from "./fleetList";
import { factoryFleetAtom, factoryIdleAtom, factoryUpNextAtom } from "./state";

/**
 * Every active delivery in the Factory environments under "Needs you", then "Running", and each
 * project's Up next below; a Factory environment that is not connected is named instead. Rows
 * carry their own moves (see `FactoryFleetRow`). It reads again on focus and on pull to refresh.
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
  const nowMs = useNowMinuteMs();
  const { items, summary } = useMemo(
    () => mobileFleetList(fleet.environments, { projects, environments }, messages, nowMs),
    [environments, fleet.environments, messages, nowMs, projects],
  );
  const connectedIds = new Set(
    environments
      .filter((entry) => entry.connectionState === "connected")
      .map((entry) => entry.environmentId),
  );
  const factoryEnvironmentIds = new Set(fleet.environments.map((entry) => entry.environmentId));
  const factoryProjects = projects.filter((project) =>
    factoryEnvironmentIds.has(project.environmentId),
  );
  const readable = new Set(useReadableWorkEnvironments());
  const readableProjects = factoryProjects
    .filter((project) => readable.has(project.environmentId))
    .map((project) => ({ environmentId: project.environmentId, projectId: project.id }));
  const upNext = useAtomValue(factoryUpNextAtom(readableProjects));
  // With one project, nothing running and nothing queued, say what its open items wait on.
  const soleProject = readableProjects.length === 1 ? readableProjects[0] : undefined;
  const idle = !fleet.loading && items.length === 0 && upNext.length === 0;
  const idleReason = factoryIdleReason(
    useAtomValue(factoryIdleAtom(idle && soleProject !== undefined ? [soleProject] : [])),
    messages,
  );
  const [removed, setRemoved] = useState<{ readonly id: number; readonly toast: WorkUndoToast }>();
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
        data={items}
        // One item line with a reason measures about 106pt, without one about 86pt; a blocked
        // row's step adds up to two lines, and its button about 54pt.
        estimatedItemSize={104}
        keyExtractor={(item) => item.key}
        getItemType={(item) => item.type}
        recycleItems
        itemsAreEqual={sameItem}
        refreshControl={
          <RefreshControl refreshing={fleet.refreshing && items.length > 0} onRefresh={refresh} />
        }
        ListHeaderComponent={
          <>
            {summary.length > 0 ? <FactorySummary parts={summary} /> : null}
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
              detail={idleReason ?? gt`Deliver an item from Work and its progress shows here.`}
              actionLabel={gt`Open Work`}
              onAction={() => navigation.navigate("WorkList", soleProject ?? {})}
            />
          )
        }
        ListFooterComponent={
          <>
            {removed === undefined ? null : (
              <FactoryUpNextNotice key={removed.id} toast={removed.toast} />
            )}
            {factoryProjects.map((project) => (
              <FactoryUpNext
                key={JSON.stringify([project.environmentId, project.id])}
                environmentId={project.environmentId}
                projectId={project.id}
                title={project.title}
                list={upNext.find(
                  (list) =>
                    list.environmentId === project.environmentId && list.projectId === project.id,
                )}
                deliveries={
                  fleet.environments
                    .find((entry) => entry.environmentId === project.environmentId)
                    ?.deliveries?.filter((delivery) => delivery.projectId === project.id) ?? null
                }
                // Pushes WorkItem over this screen on the same native stack, as fleet rows do, so
                // Back or swipe-back pops to Factory as it was, like closing an item on the web.
                onOpen={(ref) =>
                  navigation.navigate("WorkItem", {
                    environmentId: project.environmentId,
                    projectId: project.id,
                    sourceId: ref.sourceId,
                    itemId: ref.itemId,
                  })
                }
                onRemoved={(toast) => setRemoved((last) => ({ id: (last?.id ?? 0) + 1, toast }))}
              />
            ))}
          </>
        }
        renderItem={({ item }) =>
          item.type === "heading" ? (
            <SectionHeading section={item.section} count={item.count} />
          ) : (
            <FactoryFleetRow
              key={item.row.key}
              row={item.row}
              connected={connectedIds.has(item.row.fleet.environmentId)}
              onOpen={() => navigation.navigate(item.row.target.name, item.row.target.params)}
            />
          )
        }
      />
    </View>
  );
}

/** How the list stands, on one line; what needs you in the warning tone. */
function FactorySummary({ parts }: { readonly parts: ReadonlyArray<FactorySummaryPart> }) {
  return (
    <Text className="px-4 pt-2 pb-1 text-sm text-foreground-muted tabular-nums">
      {parts.map((part, index) => (
        <Text key={part.kind}>
          {index === 0 ? null : " · "}
          <Text className={part.kind === "needsYou" ? "text-adaptive-amber-700-300" : undefined}>
            {part.text}
          </Text>
        </Text>
      ))}
    </Text>
  );
}

function SectionHeading({
  section,
  count,
}: {
  readonly section: Extract<MobileFleetListItem, { type: "heading" }>["section"];
  readonly count: number;
}) {
  const gt = useGT();
  const heading = section === "needsYou" ? gt`Needs you` : gt`Running`;
  return (
    <Text
      accessibilityRole="header"
      className="px-4 pt-4 pb-1 text-xs font-t3-medium text-foreground-muted tabular-nums"
    >
      {heading} · {count}
    </Text>
  );
}

const sameItem = (left: MobileFleetListItem, right: MobileFleetListItem) =>
  left.type === "heading"
    ? right.type === "heading" && left.section === right.section && left.count === right.count
    : right.type === "row" && sameRow(left.row, right.row);

const sameRow = (left: MobileFleetRow, right: MobileFleetRow) =>
  left.key === right.key &&
  left.project === right.project &&
  left.item === right.item &&
  left.nextAction === right.nextAction &&
  left.status === right.status &&
  left.stage === right.stage &&
  left.stages.length === right.stages.length &&
  left.stages.every((step, index) => step.state === right.stages[index]?.state) &&
  left.elapsed === right.elapsed &&
  left.line === right.line &&
  left.lineIsSummary === right.lineIsSummary &&
  left.repositories === right.repositories &&
  left.forYou === right.forYou &&
  left.nextStep === right.nextStep &&
  left.facts === right.facts &&
  left.fleet.action === right.fleet.action &&
  left.fleet.deliveryStatus === right.fleet.deliveryStatus &&
  left.fleet.family === right.fleet.family &&
  left.fleet.controls.stop === right.fleet.controls.stop &&
  left.fleet.controls.resume === right.fleet.controls.resume &&
  left.fleet.controls.cancel === right.fleet.controls.cancel &&
  left.fleet.pullRequest?.url === right.fleet.pullRequest?.url &&
  left.fleet.pullRequest?.threadId === right.fleet.pullRequest?.threadId &&
  left.fleet.authorThreadId === right.fleet.authorThreadId &&
  left.fleet.waitsOnThreadId === right.fleet.waitsOnThreadId &&
  left.fleet.askingThreadId === right.fleet.askingThreadId;
