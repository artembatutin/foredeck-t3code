import { useAtomValue } from "@effect/atom-react";
import {
  FACTORY_QUEUE_TEXT,
  factoryAutomaticStartScope,
  factoryAutomaticStartSettings,
  factoryDeliverable,
  factoryDeliveryInProgress,
  factoryDeliveriesInProgress,
  factoryErrorText,
  factoryOwnersMoveInProgress,
  factoryNeedsOwner,
  factoryQueuedItemLine,
  factoryQueuedItemStatusText,
  factoryQueueState,
  factoryStartRefusalText,
} from "@t3tools/client-runtime/fd/factory";
import { workWriteOutcome } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FACTORY_AUTOPILOT_LABEL, type FactoryDelivery } from "@t3tools/contracts/fd/factory";
import type { WorkItemDetail, WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { useProject } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkWritable, workCommands } from "../work-management";
import { confirmFactoryDeliver } from "./confirmNeedsOwner";
import { SectionTitle } from "./Control";
import { factoryEnvironment, factoryUpNextAtom } from "./state";
import { useFactoryDeliverState, useFactoryStart } from "./useFactoryDeliver";

export type FactoryQueueItem = Pick<WorkItemSummary, "ref"> &
  Partial<
    Pick<
      WorkItemDetail,
      "status" | "labels" | "held" | "blocked" | "capabilities" | "invalid" | "updatedAt"
    >
  >;

/**
 * Queues the item for Factory's automatic start, or takes it out, and says what it waits for. With
 * automatic start off it offers no queue; a queued item offers Deliver now, turning automatic start
 * on for the project, and Remove from queue, leaving Deliver now out where the card offers the start.
 * `standalone` titles an item never delivered.
 */
export function FactoryQueueBlock({
  environmentId,
  projectId,
  item,
  deliveries,
  standalone,
  openThread = false,
  onStart,
  cardOffersStart = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: FactoryQueueItem;
  /** The project's deliveries; null until they load. */
  readonly deliveries: ReadonlyArray<FactoryDelivery> | null;
  readonly standalone: boolean;
  /** Whether a linked thread of the item is open, which Factory waits on before it starts it. */
  readonly openThread?: boolean;
  /** Opens the item's start sheet, where Deliver now goes when its start is refused for setup. */
  readonly onStart?: (() => void) | undefined;
  /** Whether the item's card already offers its start, so the block does not offer it again. */
  readonly cardOffersStart?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const project = { environmentId, input: { projectId } };
  const settings = useEnvironmentQuery(factoryEnvironment.settings(project));
  const nextStatus = useEnvironmentQuery(factoryEnvironment.nextStatus(project));
  const updateItem = useAtomCommand(workCommands.updateItem, { reportFailure: false });
  const writable = useWorkWritable(environmentId, workCommands.updateItem, "items.write");
  const target = { environmentId, projectId, itemRef: item.ref };
  const { destination } = useFactoryDeliverState(target);
  const start = useFactoryStart();
  const read = useAtomCommand(factoryEnvironment.readSettings, { reportFailure: false });
  const save = useAtomCommand(factoryEnvironment.setSettings, { reportFailure: false });
  const settingsWritable = useAtomValue(
    factoryEnvironment.setSettings.permissionAtom(environmentId),
  );
  const projectTitle = useProject({ environmentId, projectId })?.title;
  const [pending, setPending] = useState<"label" | "deliver" | "automatic" | null>(null);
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
  const off = state === "off";
  const upNext = useAtomValue(
    factoryUpNextAtom(off && settingsWritable ? [{ environmentId, projectId }] : []),
  );
  if (state === "none") return null;

  const labelsAllowed = item.capabilities?.fields.includes("labels") === true;
  const queued = state === "queued";
  const changeLabel = async () => {
    setPending("label");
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
    setPending(null);
    if (outcome._tag === "failed" || outcome._tag === "stale") setError(outcome.message);
  };
  const deliver = async () => {
    const text = {
      question: gt`This item waits on you. Deliver anyway?`,
      cancel: gt`Cancel`,
      deliver: gt`Deliver`,
    };
    if (!(await confirmFactoryDeliver(item, text))) return;
    setPending("deliver");
    setError(null);
    const failure = factoryStartRefusalText(await start(target), onStart);
    setPending(null);
    if (failure !== null) setError(failure);
  };
  // A save replaces the whole object, so it starts from the server's copy, as the setup fix does.
  const turnOnAutomatic = async () => {
    setPending("automatic");
    setError(null);
    const fresh = await read({ environmentId, input: { projectId } });
    const stored =
      fresh._tag === "Failure"
        ? fresh
        : await save({
            environmentId,
            input: { projectId, settings: factoryAutomaticStartSettings(fresh.value) },
          });
    setPending(null);
    if (stored._tag === "Failure") setError(factoryErrorText(stored.cause));
    else settings.refresh();
  };
  const deliverAllowed = factoryDeliverable({ ...destination, environmentId, itemRef: item.ref });
  const removeAllowed = labelsAllowed && writable && (item.invalid ?? null) === null;
  const list = upNext.find((entry) => entry.projectId === projectId);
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

  const block = off ? (
    <View className="gap-2">
      <Text selectable className="text-xs text-foreground-muted">
        {messages(FACTORY_QUEUE_TEXT.queuedOff)}
      </Text>
      {deliverAllowed && !cardOffersStart ? (
        <Button
          label={messages(FACTORY_QUEUE_TEXT.deliverNow)}
          icon="hammer"
          loading={pending === "deliver"}
          disabled={pending !== null}
          onPress={() => void deliver()}
        />
      ) : null}
      {settingsWritable ? (
        <Button
          label={messages(FACTORY_QUEUE_TEXT.turnOnAutomatic)}
          icon="bolt.circle"
          tone="secondary"
          loading={pending === "automatic"}
          disabled={pending !== null}
          onPress={() => void turnOnAutomatic()}
        />
      ) : null}
      {settingsWritable && projectTitle !== undefined ? (
        <Text className="text-xs text-foreground-muted">
          {factoryAutomaticStartScope(
            {
              project: projectTitle,
              queued: list === undefined ? null : list.rows.length,
              more: list?.more ?? false,
            },
            messages,
          )}
        </Text>
      ) : null}
      {removeAllowed ? (
        <Button
          label={messages(
            pending === "label" ? FACTORY_QUEUE_TEXT.removing : FACTORY_QUEUE_TEXT.remove,
          )}
          icon="xmark"
          tone="secondary"
          loading={pending === "label"}
          disabled={pending !== null}
          onPress={() => void changeLabel()}
        />
      ) : null}
      {error !== null ? <ErrorBanner message={error} /> : null}
    </View>
  ) : (
    <View className="gap-2">
      {labelsAllowed ? (
        <ListSection>
          <ListActionRow
            icon={queued ? "xmark" : "tray.and.arrow.down"}
            label={
              queued
                ? messages(
                    pending === "label" ? FACTORY_QUEUE_TEXT.removing : FACTORY_QUEUE_TEXT.remove,
                  )
                : messages(
                    pending === "label" ? FACTORY_QUEUE_TEXT.queuing : FACTORY_QUEUE_TEXT.queue,
                  )
            }
            description={line}
            loading={pending === "label"}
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
