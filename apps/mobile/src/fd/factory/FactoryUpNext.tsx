import {
  factoryNeedsOwner,
  factoryQueueHeldText,
  factoryQueueHoldingItem,
  type FactoryUpNextList,
  factoryUpNextReason,
} from "@t3tools/client-runtime/fd/factory";
import {
  removeWorkLabel,
  workQueueBeforeLabel,
  type WorkUndoToast,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef, WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ThreadSwipeable } from "../../features/home/thread-swipe-actions";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkWritable, workCommands } from "../work-management";
import { factoryEnvironment } from "./state";

/** How many items that can start are listed; the rest fold into one line. */
const SHOWN = 3;

/**
 * A project's Up next: why its queue is held, or what its next start waits for, then the first
 * items that can start in Factory's order and one line folding the rest. Swiping a row offers
 * Remove from queue; `onRemoved` gets the Undo, kept by the screen so it outlives the row.
 */
export function FactoryUpNext({
  environmentId,
  projectId,
  title,
  list,
  deliveries,
  onOpen,
  onRemoved,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
  /** The project's queued items; undefined when none are queued or Work cannot be read. */
  readonly list: FactoryUpNextList | undefined;
  /** The project's deliveries; null while they load. */
  readonly deliveries: Parameters<typeof factoryUpNextReason>[1];
  readonly onOpen: (ref: WorkItemRef) => void;
  readonly onRemoved: (toast: WorkUndoToast) => void;
}) {
  const messages = useMessages();
  const gt = useGT();
  const project = { environmentId, input: { projectId } };
  const settings = useEnvironmentQuery(factoryEnvironment.settings(project));
  const nextStatus = useEnvironmentQuery(factoryEnvironment.nextStatus(project));
  const start = list?.start ?? settings.data?.pipeline.start;
  const held =
    list === undefined || start === undefined
      ? null
      : factoryQueueHeldText({ title, start, status: nextStatus.data, deliveries }, messages);
  const reason =
    held === null && start === "automatic"
      ? factoryUpNextReason(nextStatus.data, deliveries, messages)
      : null;
  if (held === null && reason === null && list === undefined) return null;
  const holding = reason === null ? null : factoryQueueHoldingItem(nextStatus.data);

  const rows = list?.rows ?? [];
  const ready = rows.filter(({ item }) => !item.blocked);
  const shown = ready.slice(0, SHOWN);
  // Factory starts none waiting on the owner, so the numbers count only the others.
  const positions = new Map<WorkItemSummary, number>();
  for (const { item } of ready) {
    if (!factoryNeedsOwner(item)) positions.set(item, positions.size + 1);
  }
  const more = ready.length - shown.length;
  const waiting = rows.length - ready.length;
  const fold =
    more > 0 && waiting > 0
      ? gt`${{ more }} more, ${{ waiting }} waiting on other items`
      : more > 0
        ? gt`${{ more }} more`
        : waiting > 0
          ? gt`${{ waiting }} waiting on other items`
          : null;
  return (
    <View className="gap-1 pt-3">
      <View className="gap-0.5 px-4">
        <Text className="text-xs text-foreground-tertiary" numberOfLines={1}>
          {reason === null ? gt`Up next · ${{ title }}` : title}
        </Text>
        {held !== null ? (
          <Text selectable className="text-sm text-adaptive-amber-700-300">
            {held}
          </Text>
        ) : reason !== null ? (
          <Text selectable className="text-sm text-foreground-muted">
            {gt`Up next · ${{ reason }}`}
          </Text>
        ) : null}
        {holding === null ? null : (
          <View className="flex-row">
            <Button
              tone="text"
              size="compact"
              label={gt`Open ${{ key: holding.key }}`}
              onPress={() => onOpen(holding.ref)}
            />
          </View>
        )}
      </View>
      {shown.map(({ item, source, before }) => (
        <UpNextRow
          key={`${item.ref.sourceId}:${item.ref.itemId}`}
          environmentId={environmentId}
          item={item}
          position={positions.get(item) ?? null}
          before={before === undefined ? null : workQueueBeforeLabel(before, messages)}
          removable={source.capabilities.fields.includes("labels")}
          onOpen={() => onOpen(item.ref)}
          onRemoved={onRemoved}
        />
      ))}
      {fold === null && list?.more !== true ? null : (
        <Text className="px-4 text-xs text-foreground-muted tabular-nums">
          {[fold, list?.more === true ? gt`More items are queued.` : null]
            .filter((part) => part !== null)
            .join(" · ")}
        </Text>
      )}
    </View>
  );
}

function UpNextRow({
  environmentId,
  item,
  position,
  before,
  removable,
  onOpen,
  onRemoved,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: WorkItemSummary;
  /**
   * Where it stands in the order Factory starts the project's items, from 1; null when it waits on
   * its owner.
   */
  readonly position: number | null;
  /** Why it starts ahead of its own priority (`before fd-x`); null when it does not. */
  readonly before: string | null;
  /** Whether its source edits labels. */
  readonly removable: boolean;
  readonly onOpen: () => void;
  readonly onRemoved: (toast: WorkUndoToast) => void;
}) {
  const gt = useGT();
  const { width } = useWindowDimensions();
  const updateItem = useAtomCommand(workCommands.updateItem, { reportFailure: false });
  const writable = useWorkWritable(environmentId, workCommands.updateItem, "items.write");
  const [error, setError] = useState<string | null>(null);
  const waitsOnYou = gt`Waits on you`;
  const remove = async () => {
    setError(null);
    const outcome = await removeWorkLabel({
      label: FACTORY_AUTOPILOT_LABEL,
      title: gt`${{ key: item.key }} removed from the queue`,
      undoLabel: gt`Undo`,
      undone: gt`Undone. ${{ key: item.key }} is queued again`,
      changeLabels: async (labels) =>
        workWriteOutcome(await updateItem({ environmentId, input: { ref: item.ref, labels } })),
      toasts: { add: onRemoved },
    });
    if (outcome._tag === "failed" || outcome._tag === "stale") setError(outcome.message);
  };
  const row = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        position === null
          ? `${item.key} ${item.title}, ${waitsOnYou}`
          : `${position}. ${item.key} ${item.title}`
      }
      onPress={onOpen}
      className="flex-row items-center gap-3 bg-screen px-4 py-2"
    >
      <Text className="w-4 text-xs text-foreground-tertiary tabular-nums">{position}</Text>
      <View className="min-w-0 flex-1">
        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
          {[item.key, position === null ? waitsOnYou : null, before]
            .filter((part) => part !== null)
            .join(" · ")}
        </Text>
        <Text className="text-sm text-foreground" numberOfLines={1}>
          {item.title}
        </Text>
      </View>
    </Pressable>
  );
  const removeLabel = gt`Remove from queue`;
  return (
    <View>
      {removable && writable ? (
        <ThreadSwipeable
          backgroundColor="transparent"
          fullSwipeAction="primary"
          fullSwipeWidth={width - 32}
          onDelete={() => void remove()}
          primaryAction={{
            accessibilityLabel: gt`Remove ${{ key: item.key }} from the queue`,
            destructive: true,
            icon: "minus",
            label: removeLabel,
            onPress: () => void remove(),
          }}
          secondaryAction={null}
          threadKey={`factory-up-next:${item.ref.sourceId}:${item.ref.itemId}`}
          threadTitle={item.title}
        >
          {() => row}
        </ThreadSwipeable>
      ) : (
        row
      )}
      {error === null ? null : (
        <View className="px-4 pb-1">
          <ErrorBanner message={error} />
        </View>
      )}
    </View>
  );
}

/**
 * What a removal from the queue said, with its Undo; once pressed, what the Undo did. The screen
 * keys it by removal, so a later one starts afresh.
 */
export function FactoryUpNextNotice({ toast }: { readonly toast: WorkUndoToast }) {
  const gt = useGT();
  const [state, setState] = useState<"open" | "pending" | "undone" | "failed">("open");
  const undo = async () => {
    setState("pending");
    setState((await toast.undo.run()) ? "undone" : "failed");
  };
  const message =
    state === "undone"
      ? toast.undo.undone
      : state === "failed"
        ? gt`Undo did not apply. Queue the item again from Work.`
        : toast.title;
  return (
    <View className="mx-4 mt-3 flex-row items-center gap-3 rounded-2xl bg-grouped-card px-4 py-2">
      <Text className="min-w-0 flex-1 text-sm font-t3-medium text-foreground">{message}</Text>
      {state === "open" || state === "pending" ? (
        <Button
          size="compact"
          tone="text"
          label={toast.undo.label}
          disabled={state === "pending"}
          onPress={() => void undo()}
        />
      ) : null}
    </View>
  );
}
