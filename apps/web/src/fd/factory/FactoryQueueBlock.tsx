import {
  FACTORY_QUEUE_TEXT,
  factoryDeliveryInProgress,
  factoryDeliveriesInProgress,
  factoryNextStatusFromMainCheck,
  factoryOwnersMoveInProgress,
  factoryQueuedItemLine,
  factoryQueuedItemStatusText,
  factoryQueueState,
} from "@t3tools/client-runtime/fd/factory";
import { workWriteOutcome } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL, type FactoryDelivery } from "@t3tools/contracts/fd/factory";
import type { WorkItemDetail, WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useMessages } from "gt-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkWritable, workCommands } from "../work-management";
import { FactorySettingsLink } from "./FactorySettingsLink";
import { factoryEnvironment } from "./state";

export type FactoryQueueItem = Pick<WorkItemSummary, "ref"> &
  Partial<
    Pick<
      WorkItemDetail,
      "status" | "labels" | "held" | "blocked" | "capabilities" | "invalid" | "updatedAt"
    >
  >;

interface FactoryQueueProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: FactoryQueueItem;
  /** The project's deliveries; null until they load. */
  readonly deliveries: ReadonlyArray<FactoryDelivery> | null;
  /** Whether a linked thread of the item is open, which Factory waits on before it starts it. */
  readonly openThread?: boolean;
}

/** What the queue block's line says, and whether it ends with the Factory settings link. */
function useFactoryQueueLine(
  { environmentId, projectId, item, deliveries, openThread = false }: FactoryQueueProps,
  enabled = true,
) {
  const messages = useMessages();
  const project = { environmentId, input: { projectId } };
  const settings = useEnvironmentQuery(enabled ? factoryEnvironment.settings(project) : null);
  const nextStatus = useEnvironmentQuery(enabled ? factoryEnvironment.nextStatus(project) : null);
  const inProgress = factoryDeliveryInProgress(deliveries, item.ref);
  const state =
    !enabled || item.status === undefined || item.labels === undefined || inProgress === null
      ? "none"
      : factoryQueueState({
          item: { ...item, status: item.status, labels: item.labels },
          settings: settings.data,
          deliveryInProgress: inProgress,
        });
  const queued = state === "queued";
  const waiting =
    state === "none" || state === "off"
      ? null
      : queued && item.blocked === true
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
  // A blocked item's line is not the attempt's, so it gets no link.
  const fromMainCheck =
    queued &&
    item.blocked !== true &&
    waiting !== null &&
    factoryNextStatusFromMainCheck(nextStatus.data);
  const line = queued ? factoryQueuedItemLine({ openThread, waiting }, messages) : (waiting ?? "");
  return {
    state,
    queued,
    line,
    settingsLink: state === "off" || (fromMainCheck && !openThread),
  };
}

/**
 * What the item's card header takes from its queue block, when shown: whether the item is queued,
 * and whether the block already links to the Factory settings.
 */
export function useFactoryQueueHeader(props: FactoryQueueProps, enabled: boolean) {
  const { queued, settingsLink } = useFactoryQueueLine(props, enabled);
  return { queued, settingsLink };
}

/**
 * Queues the item for Factory's automatic start, or takes it out, by its autopilot label, and says
 * what a queued item waits for. While the project does not start deliveries by itself it says so
 * and opens the Factory settings instead; it sits inside the item's Factory section.
 */
export function FactoryQueueBlock(props: FactoryQueueProps) {
  const { environmentId, projectId, item } = props;
  const messages = useMessages();
  const { state, queued, line, settingsLink } = useFactoryQueueLine(props);
  const updateItem = useAtomCommand(workCommands.updateItem);
  const writable = useWorkWritable(environmentId, workCommands.updateItem, "items.write");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (state === "none") return null;
  if (state === "off") {
    const carriesLabel = item.labels?.includes(FACTORY_AUTOPILOT_LABEL) === true;
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <p className="min-w-0 flex-1 text-muted-foreground text-xs">
          {messages(carriesLabel ? FACTORY_QUEUE_TEXT.queuedOff : FACTORY_QUEUE_TEXT.off)}
        </p>
        <FactorySettingsLink
          environmentId={environmentId}
          projectId={projectId}
          section="factory-pipeline"
        />
      </div>
    );
  }

  const labelsAllowed = item.capabilities?.fields.includes("labels") === true;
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
  return (
    <div className="space-y-1 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-muted-foreground text-xs">{line}</p>
        {settingsLink ? (
          <FactorySettingsLink environmentId={environmentId} projectId={projectId} />
        ) : null}
        {labelsAllowed ? (
          <Button
            size="xs"
            variant="outline"
            disabled={pending || !writable || (item.invalid ?? null) !== null}
            onClick={() => void changeLabel()}
          >
            {queued
              ? messages(pending ? FACTORY_QUEUE_TEXT.removing : FACTORY_QUEUE_TEXT.remove)
              : messages(pending ? FACTORY_QUEUE_TEXT.queuing : FACTORY_QUEUE_TEXT.queue)}
          </Button>
        ) : null}
      </div>
      {labelsAllowed ? null : (
        <p className="text-muted-foreground text-xs">
          {messages(FACTORY_QUEUE_TEXT.labelsUnsupported)}
        </p>
      )}
      {error !== null ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
