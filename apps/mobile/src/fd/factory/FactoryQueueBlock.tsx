import { useNavigation } from "@react-navigation/native";
import {
  FACTORY_QUEUE_TEXT,
  FACTORY_START_SETUP_TEXT,
  factoryDeliveryInProgress,
  factoryDeliveriesInProgress,
  factoryOwnersMoveInProgress,
  factoryNeedsOwner,
  factoryQueuedItemLine,
  factoryQueuedItemStatusText,
  factoryQueueState,
} from "@t3tools/client-runtime/fd/factory";
import { workWriteOutcome } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL, type FactoryDelivery } from "@t3tools/contracts/fd/factory";
import type { WorkItemDetail, WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkWritable, workCommands } from "../work-management";
import { SectionTitle } from "./Control";
import { factoryEnvironment } from "./state";

export type FactoryQueueItem = Pick<WorkItemSummary, "ref"> &
  Partial<
    Pick<
      WorkItemDetail,
      "status" | "labels" | "held" | "blocked" | "capabilities" | "invalid" | "updatedAt"
    >
  >;

/**
 * Queues the item for Factory's automatic start, or takes it out, by its autopilot label, and says
 * what a queued item waits for. While the project does not start deliveries by itself it offers no
 * queue, and a queued item says it will not start and opens the Factory settings; `standalone`
 * gives it the Factory title of an item never delivered.
 */
export function FactoryQueueBlock({
  environmentId,
  projectId,
  item,
  deliveries,
  standalone,
  openThread = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: FactoryQueueItem;
  /** The project's deliveries; null until they load. */
  readonly deliveries: ReadonlyArray<FactoryDelivery> | null;
  readonly standalone: boolean;
  /** Whether a linked thread of the item is open, which Factory waits on before it starts it. */
  readonly openThread?: boolean;
}) {
  const messages = useMessages();
  const navigation = useNavigation();
  const project = { environmentId, input: { projectId } };
  const settings = useEnvironmentQuery(factoryEnvironment.settings(project));
  const nextStatus = useEnvironmentQuery(factoryEnvironment.nextStatus(project));
  const updateItem = useAtomCommand(workCommands.updateItem, { reportFailure: false });
  const writable = useWorkWritable(environmentId, workCommands.updateItem, "items.write");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inProgress = factoryDeliveryInProgress(deliveries, item.ref);
  const state =
    item.status === undefined || item.labels === undefined || inProgress === null
      ? "none"
      : factoryQueueState({
          item: { ...item, status: item.status, labels: item.labels },
          settings: settings.data,
          deliveryInProgress: inProgress,
        });
  if (state === "none") return null;

  const labelsAllowed = item.capabilities?.fields.includes("labels") === true;
  const queued = state === "queued";
  const changeLabel = async () => {
    setPending(true);
    setError(null);
    const label = [FACTORY_AUTOPILOT_LABEL];
    const outcome = workWriteOutcome(
      await updateItem({
        environmentId,
        input: {
          ref: item.ref,
          labels: queued ? { add: [], remove: label } : { add: label, remove: [] },
        },
      }),
    );
    setPending(false);
    if (outcome._tag === "failed" || outcome._tag === "stale") setError(outcome.message);
  };
  const waiting =
    queued && item.blocked === true
      ? messages(FACTORY_QUEUE_TEXT.blocked)
      : queued
        ? factoryQueuedItemStatusText(
            nextStatus.data,
            item,
            factoryDeliveriesInProgress(deliveries),
            messages,
            factoryOwnersMoveInProgress(deliveries),
          )
        : messages(FACTORY_QUEUE_TEXT.queueNote);
  const line = queued
    ? factoryQueuedItemLine({ needsOwner: factoryNeedsOwner(item), openThread, waiting }, messages)
    : (waiting ?? "");

  const block =
    state === "off" ? (
      <View className="gap-2">
        <Text selectable className="text-xs text-foreground-muted">
          {messages(FACTORY_QUEUE_TEXT.queuedOff)}
        </Text>
        <Button
          label={messages(FACTORY_START_SETUP_TEXT.openSettings)}
          icon="gearshape"
          onPress={() => navigation.navigate("FactorySettings", { environmentId, projectId })}
        />
      </View>
    ) : (
      <View className="gap-2">
        {labelsAllowed ? (
          <ListSection>
            <ListActionRow
              icon={queued ? "xmark" : "tray.and.arrow.down"}
              label={
                queued
                  ? messages(pending ? FACTORY_QUEUE_TEXT.removing : FACTORY_QUEUE_TEXT.remove)
                  : messages(pending ? FACTORY_QUEUE_TEXT.queuing : FACTORY_QUEUE_TEXT.queue)
              }
              description={line}
              loading={pending}
              disabled={!writable || (item.invalid ?? null) !== null}
              onPress={() => void changeLabel()}
            />
          </ListSection>
        ) : (
          <>
            <Text selectable className="text-xs text-foreground-muted">
              {line}
            </Text>
            <Text className="text-xs text-foreground-muted">
              {messages(FACTORY_QUEUE_TEXT.labelsUnsupported)}
            </Text>
          </>
        )}
        {error !== null ? <ErrorBanner message={error} /> : null}
      </View>
    );
  if (!standalone) return block;
  return (
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Factory is a product name
    <View className="gap-3" accessibilityLabel="Factory">
      <SectionTitle>
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- Factory is a product name */}
        Factory
      </SectionTitle>
      {block}
    </View>
  );
}
