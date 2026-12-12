import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  factoryFleetNotices,
  type FactorySummaryPart,
  factoryUpNextReason,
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
import { useNowMinuteMs } from "../../lib/clock";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { FactoryStageMarks } from "./FactoryStageStrip";
import { type MobileFleetListItem, type MobileFleetRow, mobileFleetList } from "./fleetList";
import { factoryEnvironment, factoryFleetAtom } from "./state";

/**
 * Every active delivery in the Factory environments, under a summary line and the headings
 * "Needs you", then "Running"; a Factory environment that is not connected is named instead.
 * Each row opens its item's Work item screen. It reads the deliveries again on focus and on
 * pull to refresh.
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
        data={items}
        // One item line with a reason measures about 106pt, without one about 86pt; a blocked
        // row's step adds up to two lines.
        estimatedItemSize={96}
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
            {factoryProjects.map((project) => (
              <NextStartNotice
                key={JSON.stringify([project.environmentId, project.id])}
                environmentId={project.environmentId}
                projectId={project.id}
                title={project.title}
                deliveries={
                  fleet.environments
                    .find((entry) => entry.environmentId === project.environmentId)
                    ?.deliveries?.filter((delivery) => delivery.projectId === project.id) ?? null
                }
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
        renderItem={({ item }) =>
          item.type === "heading" ? (
            <SectionHeading section={item.section} count={item.count} />
          ) : (
            <FleetRow
              row={item.row}
              onPress={() => navigation.navigate(item.row.target.name, item.row.target.params)}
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

/** What a project that starts deliveries by itself is waiting for, after its last attempt. */
function NextStartNotice({
  environmentId,
  projectId,
  title,
  deliveries,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
  /** The project's deliveries; null while they load. */
  readonly deliveries: Parameters<typeof factoryUpNextReason>[1];
}) {
  const messages = useMessages();
  const gt = useGT();
  const project = { environmentId, input: { projectId } };
  const settings = useEnvironmentQuery(factoryEnvironment.settings(project));
  const nextStatus = useEnvironmentQuery(factoryEnvironment.nextStatus(project));
  if (settings.data?.pipeline.start !== "automatic") return null;
  const reason = factoryUpNextReason(nextStatus.data, deliveries, messages);
  if (reason === null) return null;
  return (
    <View className="gap-0.5 px-4 pt-2 pb-1">
      <Text className="text-xs text-foreground-tertiary" numberOfLines={1}>
        {title}
      </Text>
      <Text selectable className="text-sm text-foreground-muted">
        {gt`Up next · ${{ reason }}`}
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
  const { forYou } = row;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        row.item,
        row.project,
        row.nextAction,
        row.status,
        row.stage,
        row.elapsed,
        row.line,
        row.nextStep,
        row.facts,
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
          <FactoryStageMarks steps={row.stages} />
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
            {row.project}
            <Text className="text-foreground-tertiary tabular-nums">
              {row.stage !== undefined ? ` · ${row.stage}` : null}
              {row.elapsed.length > 0 ? ` · ${row.elapsed}` : null}
            </Text>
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
        {row.line !== undefined ? (
          <Text
            className={
              forYou ? "text-sm text-adaptive-amber-700-300" : "text-sm text-foreground-muted"
            }
            numberOfLines={2}
          >
            {row.line}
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
      </View>
    </Pressable>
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
  left.forYou === right.forYou &&
  left.nextStep === right.nextStep &&
  left.facts === right.facts;
