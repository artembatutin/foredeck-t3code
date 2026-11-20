import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { LegendList } from "@legendapp/list/react-native";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { T, useGT, Var } from "gt-react-native";
import { useCallback, useMemo } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useProjects } from "../../state/entities";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { type MobileFleetRow, mobileFleetRows } from "./fleetList";
import { factoryFleetAtom } from "./state";

/**
 * Every active delivery across the connected environments that serve Factory, those that need
 * you first; a Factory environment that is not connected is named instead. Each row opens its
 * item's Work item screen, whose Factory section shows the timeline and controls. It reads the
 * deliveries again when it comes into focus and on pull to refresh. Registered by the app's Stack.
 */
export function FactoryListScreen() {
  const gt = useGT();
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
    () => mobileFleetRows(fleet.environments, { projects, environments }),
    [environments, fleet.environments, projects],
  );

  const labelOf = (environmentId: EnvironmentId) =>
    environments.find((entry) => entry.environmentId === environmentId)?.environmentLabel ??
    environmentId;
  const disconnected = fleet.disconnected.map(labelOf);

  if (fleet.environments.length === 0) {
    return (
      <View className="flex-1 justify-center bg-screen">
        <EmptyState
          variant="plain"
          title={disconnected.length > 0 ? gt("Factory is offline") : gt("Factory isn't available")}
          detail={
            disconnected.length > 0
              ? gt("Reconnect to {environments} to see its deliveries.", {
                  environments: disconnected.join(", "),
                })
              : gt("Connect to a server that offers Factory to follow its deliveries here.")
          }
        />
      </View>
    );
  }

  const failed = fleet.failed.map(labelOf);
  return (
    <View className="flex-1 bg-screen">
      <LegendList
        renderScrollComponent={NativeScrollView}
        className="flex-1"
        contentContainerStyle={{ paddingBottom: 32 }}
        contentInsetAdjustmentBehavior="automatic"
        data={rows}
        // One item line with a reason measures about 86pt, without one about 66pt.
        estimatedItemSize={72}
        keyExtractor={(row) => row.key}
        recycleItems
        itemsAreEqual={sameRow}
        refreshControl={
          <RefreshControl refreshing={fleet.refreshing && rows.length > 0} onRefresh={refresh} />
        }
        ListHeaderComponent={
          failed.length > 0 || disconnected.length > 0 ? (
            <View className="gap-2 px-4 pt-2 pb-3">
              {failed.length > 0 ? (
                <ErrorBanner
                  message={gt("Couldn't read deliveries on {environments}.", {
                    environments: failed.join(", "),
                  })}
                />
              ) : null}
              {disconnected.length > 0 ? (
                <Text className="px-1 text-sm text-foreground-muted">
                  <T>
                    Not connected to <Var>{disconnected.join(", ")}</Var>; its deliveries are not
                    shown.
                  </T>
                </Text>
              ) : null}
            </View>
          ) : null
        }
        ListEmptyComponent={
          fleet.loading ? (
            <View className="items-center py-12">
              <ActivityIndicator
                colorClassName="accent-icon"
                accessibilityLabel={gt("Loading deliveries")}
              />
            </View>
          ) : (
            <EmptyState
              variant="plain"
              title={gt("No active deliveries")}
              detail={gt("Deliver a Work item from its screen, and its progress shows here.")}
            />
          )
        }
        renderItem={({ item: row }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={[
              row.item,
              row.project,
              row.nextAction,
              row.status,
              row.stage,
              row.needsYou,
              row.capacityNote,
            ]
              .filter(Boolean)
              .join(", ")}
            className="flex-row gap-3 px-4 active:bg-row-hover"
            onPress={() => navigation.navigate(row.target.name, row.target.params)}
          >
            <View className="pt-2.5">
              <SymbolView
                name={row.needsYou === undefined ? "circle.inset.filled" : "exclamationmark.circle"}
                size={20}
                tintColorClassName={
                  row.needsYou === undefined ? "accent-primary-text" : "accent-warning-foreground"
                }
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
                    row.needsYou === undefined
                      ? "text-2xs font-t3-medium text-foreground-muted"
                      : "text-2xs font-t3-medium text-warning"
                  }
                >
                  {row.status}
                </Text>
              </View>
              <Text
                className="text-base leading-5 font-t3-medium text-foreground"
                numberOfLines={1}
              >
                {row.item}
              </Text>
              <Text className="text-sm text-foreground-muted" numberOfLines={1}>
                {row.nextAction}
              </Text>
              {row.needsYou !== undefined ? (
                <Text className="text-sm text-warning" numberOfLines={2}>
                  {row.needsYou}
                </Text>
              ) : null}
              {row.capacityNote !== undefined ? (
                <Text className="text-sm text-foreground-muted" numberOfLines={2}>
                  {row.capacityNote}
                </Text>
              ) : null}
            </View>
          </Pressable>
        )}
      />
    </View>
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
  left.capacityNote === right.capacityNote;
