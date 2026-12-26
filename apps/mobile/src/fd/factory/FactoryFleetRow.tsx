import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  FACTORY_CANCEL_TEXT,
  factoryMergeReference,
  factoryOtherModelChoices,
  factoryProjectProviders,
} from "@t3tools/client-runtime/fd/factory";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { FactoryDelivery } from "@t3tools/contracts/fd/factory";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages } from "gt-react-native";
import { useLayoutEffect, useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Menu } from "../../components/ui/Menu";
import { useOpenWorkspaceDetail } from "../../features/layout/useOpenWorkspaceDetail";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useQuietThreadShell, useServerConfigs } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { FactoryStageMarks } from "./FactoryStageStrip";
import {
  type MobileFleetRow,
  type MobileFleetRowMenuEntry,
  mobileFleetCancelTarget,
  mobileFleetRowMenu,
} from "./fleetList";
import { factoryCommandError } from "./itemSection";
import { factoryEnvironment } from "./state";
import { useFactoryMerge } from "./useFactoryMerge";

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const MODEL_ACTION = "runOnModel:";

/**
 * A Factory list row. Tapping it opens its item; a row that needs its owner carries the move web's
 * row offers as a button (Resume, Review plan, Merge or Open thread to decide); and a long press or
 * its more button opens the native menu with Stop, Run on another model while its stage waits for a
 * usage limit, Cancel delivery behind a confirmation, and its pull request, thread and item.
 */
export function FactoryFleetRow({
  row,
  connected,
  onOpen,
}: {
  readonly row: MobileFleetRow;
  /** Whether the delivery's environment is connected on this device; commands need it. */
  readonly connected: boolean;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const openDetail = useOpenWorkspaceDetail();
  const { fleet, forYou } = row;
  const { environmentId, deliveryId } = fleet;
  const permitted = {
    stop: useAtomValue(factoryEnvironment.stop.permissionAtom(environmentId)),
    resume: useAtomValue(factoryEnvironment.resume.permissionAtom(environmentId)),
    cancel: useAtomValue(factoryEnvironment.cancel.permissionAtom(environmentId)),
    reject: useAtomValue(factoryEnvironment.rejectPlan.permissionAtom(environmentId)),
    runOnModel: useAtomValue(factoryEnvironment.runOnModel.permissionAtom(environmentId)),
  };
  const providers = factoryProjectProviders(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? NO_PROVIDERS,
    useServerConfigs().get(environmentId)?.settings,
    fleet.projectId,
  );
  const otherModels =
    fleet.limitedModel === undefined
      ? []
      : factoryOtherModelChoices(providers, fleet.limitedModel, messages);
  const stop = useAtomCommand(factoryEnvironment.stop, { reportFailure: false });
  const resume = useAtomCommand(factoryEnvironment.resume, { reportFailure: false });
  const cancel = useAtomCommand(factoryEnvironment.cancel, { reportFailure: false });
  const runOnModel = useAtomCommand(factoryEnvironment.runOnModel, { reportFailure: false });
  const [pending, setPending] = useState<"stop" | "resume" | "cancel" | "runOnModel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The confirmation's press reads the row as it is then, not as it was when the alert opened.
  const latest = useRef(fleet);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the committed row to an open native Alert's press callback
  useLayoutEffect(() => {
    latest.current = fleet;
  });
  const pullRequestThreadId = fleet.action === "merge" ? fleet.pullRequest?.threadId : undefined;
  const pullRequestThread = useQuietThreadShell(
    pullRequestThreadId === undefined ? null : scopeThreadRef(environmentId, pullRequestThreadId),
  );
  const merge = useFactoryMerge({
    environmentId,
    projectId: fleet.projectId,
    reference: factoryMergeReference({
      projectId: fleet.projectId,
      readyForReview: fleet.action === "merge",
      pullRequest: fleet.pullRequest,
      thread: pullRequestThread,
    }),
    delivery: {
      deliveryId,
      itemRef: fleet.itemRef,
      itemKey: fleet.itemKey ?? fleet.title,
      // Without its source read, the item is never marked done on merge.
      invalid: fleet.itemKey === undefined,
      ...(fleet.severalRepositories ? { repositories: fleet.repositories } : {}),
    },
  });

  const busy = pending !== null || !connected;
  const run = async (
    action: "stop" | "resume" | "cancel" | "runOnModel",
    execute: () => Promise<AtomCommandResult<FactoryDelivery, unknown>>,
  ) => {
    setPending(action);
    setError(null);
    const failure = factoryCommandError(await execute());
    setPending(null);
    if (failure !== null) setError(failure);
  };
  const control = { environmentId, input: { deliveryId } };
  const itemName = fleet.itemKey ?? fleet.title;

  const confirmCancel = () => {
    const openedFor = { deliveryId, family: fleet.family };
    Alert.alert(
      gt`Cancel the delivery of ${{ item: itemName }}?`,
      messages(FACTORY_CANCEL_TEXT[openedFor.family]),
      [
        { text: gt`Keep it`, style: "cancel" },
        {
          text: gt`Cancel delivery`,
          style: "destructive",
          onPress: () => {
            const cancelled = mobileFleetCancelTarget(latest.current, openedFor);
            if (cancelled === null) return;
            void run("cancel", () => cancel({ environmentId, input: { deliveryId: cancelled } }));
          },
        },
      ],
    );
  };

  const openThread = (threadId: NonNullable<typeof fleet.authorThreadId>) =>
    openDetail({ name: "Thread", params: { environmentId, threadId } });

  const entries = mobileFleetRowMenu(fleet, permitted);
  const titles: Record<MobileFleetRowMenuEntry, string> = {
    stop: gt`Stop after this stage`,
    runOnModel: gt`Run on another model`,
    openPullRequest: gt`Open pull request`,
    openThread: gt`Open thread`,
    openItem: gt`Open item`,
    cancel: gt`Cancel delivery`,
  };
  const menuActions = entries.map((entry) => ({
    id: entry,
    title: titles[entry],
    attributes: {
      destructive: entry === "cancel",
      disabled:
        ((entry === "stop" || entry === "cancel" || entry === "runOnModel") && busy) ||
        (entry === "runOnModel" && otherModels.length === 0),
    },
    ...(entry === "runOnModel"
      ? {
          subactions: otherModels.map((option) => ({
            id: `${MODEL_ACTION}${option.value}`,
            title: option.label,
          })),
        }
      : {}),
  }));
  const onMenuAction = (entry: string) => {
    const model = entry.startsWith(MODEL_ACTION)
      ? otherModels.find((option) => option.value === entry.slice(MODEL_ACTION.length))
      : undefined;
    if (model !== undefined) {
      void run("runOnModel", () =>
        runOnModel({ environmentId, input: { deliveryId, modelSelection: model.selection } }),
      );
    } else if (entry === "stop") void run("stop", () => stop(control));
    else if (entry === "cancel") confirmCancel();
    else if (entry === "openPullRequest" && fleet.pullRequest?.url !== undefined) {
      void tryOpenExternalUrl(fleet.pullRequest.url);
    } else if (entry === "openThread" && fleet.authorThreadId !== undefined) {
      openThread(fleet.authorThreadId);
    } else if (entry === "openItem") onOpen();
  };

  const action =
    fleet.action === "resume" ? (
      <Button
        tone="primary"
        label={
          pending === "resume" ? gt`Resuming…` : gt({ context: "verb, resume a delivery" })`Resume`
        }
        accessibilityLabel={gt`Resume ${{ item: itemName }}`}
        loading={pending === "resume"}
        disabled={busy || !permitted.resume}
        onPress={() => void run("resume", () => resume(control))}
      />
    ) : fleet.action === "answer" && fleet.askingThreadId !== undefined ? (
      <Button
        tone="primary"
        label={gt`Answer`}
        accessibilityLabel={gt`Answer the question for ${{ item: itemName }}`}
        onPress={() => {
          if (fleet.askingThreadId !== undefined) openThread(fleet.askingThreadId);
        }}
      />
    ) : fleet.action === "review_plan" ? (
      <Button
        tone="primary"
        label={gt`Review plan`}
        accessibilityLabel={gt`Review the plan for ${{ item: itemName }}`}
        onPress={onOpen}
      />
    ) : fleet.action === "decide" && fleet.waitsOnThreadId !== undefined ? (
      <Button
        tone="primary"
        label={gt`Open thread to decide`}
        onPress={() => {
          if (fleet.waitsOnThreadId !== undefined) openThread(fleet.waitsOnThreadId);
        }}
      />
    ) : fleet.action === "merge" && merge.offered ? (
      <Button
        tone="primary"
        label={merge.merging ? gt`Merging…` : gt({ context: "verb, merges a pull request" })`Merge`}
        accessibilityLabel={gt`Merge the pull request for ${{ item: itemName }}`}
        loading={merge.merging}
        disabled={merge.merging}
        onPress={merge.confirm}
      />
    ) : null;
  const failure = error ?? (fleet.action === "merge" ? merge.error : null);

  return (
    <View>
      <View className="flex-row">
        <View className="min-w-0 flex-1">
          <Menu
            title={itemName}
            shouldOpenOnLongPress
            actions={menuActions}
            onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
          >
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
                row.repositories,
                row.nextStep,
                row.facts,
              ]
                .filter(Boolean)
                .join(", ")}
              className="flex-row gap-3 pl-4 active:bg-row-hover"
              onPress={onOpen}
            >
              <View className="pt-2.5">
                <SymbolView
                  name={forYou ? "exclamationmark.circle" : "circle.inset.filled"}
                  size={20}
                  tintColorClassName={
                    forYou ? "accent-adaptive-amber-700-300" : "accent-primary-text"
                  }
                />
              </View>
              <View className="min-w-0 flex-1 gap-1 py-2.5">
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
                <Text
                  className="text-base leading-5 font-t3-medium text-foreground"
                  numberOfLines={2}
                >
                  {row.item}
                </Text>
                {row.nextAction !== undefined ? (
                  <Text className="text-sm text-foreground-muted" numberOfLines={1}>
                    {row.nextAction}
                  </Text>
                ) : null}
                {row.line !== undefined ? (
                  <Text
                    className={
                      forYou
                        ? "text-sm text-adaptive-amber-700-300"
                        : "text-sm text-foreground-muted"
                    }
                    numberOfLines={row.lineIsSummary ? 1 : 2}
                  >
                    {row.line}
                  </Text>
                ) : null}
                {row.repositories !== undefined ? (
                  // One line at every text size: it ellipsizes rather than push the row's move down.
                  <Text className="text-sm text-foreground-muted" numberOfLines={1}>
                    {row.repositories}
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
          </Menu>
          {action === null && failure === null ? null : (
            <View className="gap-2 pb-2.5 pl-12">
              {action}
              {failure === null ? null : <ErrorBanner message={failure} />}
            </View>
          )}
        </View>
        <Menu
          title={itemName}
          actions={menuActions}
          onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`More actions for ${{ label: itemName }}`}
            className="size-11 items-center justify-center active:opacity-70 android:size-12"
          >
            <SymbolView name="ellipsis" size={18} tintColorClassName="accent-icon-muted" />
          </Pressable>
        </Menu>
      </View>
      <View className="ml-12 border-b border-border-subtle" />
    </View>
  );
}
