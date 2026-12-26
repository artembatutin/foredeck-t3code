import { useAtomValue } from "@effect/atom-react";
import {
  FACTORY_QUEUE_TEXT,
  factoryAutomaticStartScope,
  factoryAutomaticStartSettings,
  factoryDeliveryInProgress,
  factoryDeliveriesInProgress,
  factoryNextStatusFromMainCheck,
  factoryOwnersMoveInProgress,
  factoryNeedsOwner,
  factoryQueuedItemLine,
  factoryQueuedItemStatusText,
  factoryQueueState,
} from "@t3tools/client-runtime/fd/factory";
import { workWriteOutcome } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FACTORY_AUTOPILOT_LABEL, type FactoryDelivery } from "@t3tools/contracts/fd/factory";
import type { WorkItemDetail, WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkWritable, workCommands } from "../work-management";
import { confirmFactoryDeliver } from "./confirmNeedsOwner";
import { factoryDeliverable, factoryErrorText, factoryStartRefusalText } from "./deliver";
import { FactorySettingsLink } from "./FactorySettingsLink";
import { useFactoryDeliverState, useFactoryStart, useFactoryUpNext } from "./hooks";
import { factoryEnvironment } from "./state";
import { FdInlineError } from "../states";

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
  /** Opens the item's start dialog, where Deliver now goes when its start is refused for setup. */
  readonly onStart?: (() => void) | undefined;
  /** Whether the item's card already offers its start, so the block does not offer it again. */
  readonly cardOffersStart?: boolean;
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
  const line = queued
    ? factoryQueuedItemLine({ needsOwner: factoryNeedsOwner(item), openThread, waiting }, messages)
    : (waiting ?? "");
  return {
    state,
    queued,
    line,
    settingsLink: state === "off" || (fromMainCheck && !openThread),
    refreshSettings: settings.refresh,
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
 * what a queued item waits for. While the project does not start deliveries by itself it offers no
 * queue, and a queued item says it will not start and offers to deliver it now, to turn automatic
 * start on, or to take it out of the queue; it sits inside the item's Factory section.
 */
export function FactoryQueueBlock(props: FactoryQueueProps) {
  const { environmentId, projectId, item } = props;
  const messages = useMessages();
  const { state, queued, line, settingsLink, refreshSettings } = useFactoryQueueLine(props);
  const updateItem = useAtomCommand(workCommands.updateItem);
  const writable = useWorkWritable(environmentId, workCommands.updateItem, "items.write");
  const [pending, setPending] = useState<"label" | "deliver" | "automatic" | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (state === "none") return null;

  const labelsAllowed = item.capabilities?.fields.includes("labels") === true;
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
  const removeAllowed = labelsAllowed && writable && (item.invalid ?? null) === null;
  if (state === "off") {
    return (
      <QueuedOffBlock
        {...props}
        pending={pending}
        setPending={setPending}
        error={error}
        setError={setError}
        removeAllowed={removeAllowed}
        remove={() => void changeLabel()}
        refreshSettings={refreshSettings}
      />
    );
  }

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
            disabled={pending !== null || !writable || (item.invalid ?? null) !== null}
            onClick={() => void changeLabel()}
          >
            {queued
              ? messages(
                  pending === "label" ? FACTORY_QUEUE_TEXT.removing : FACTORY_QUEUE_TEXT.remove,
                )
              : messages(
                  pending === "label" ? FACTORY_QUEUE_TEXT.queuing : FACTORY_QUEUE_TEXT.queue,
                )}
          </Button>
        ) : null}
      </div>
      {labelsAllowed ? null : (
        <p className="text-muted-foreground text-xs">
          {messages(FACTORY_QUEUE_TEXT.labelsUnsupported)}
        </p>
      )}
      {error !== null ? <FdInlineError>{error}</FdInlineError> : null}
    </div>
  );
}

/**
 * A queued item of a project whose automatic start is off: the line keeps saying it does not start,
 * ending with a text link to the setting, and offers Deliver now (unless the card already offers
 * the start), turning automatic start on for the whole project, and Remove from queue, each only
 * where this session may use it.
 */
function QueuedOffBlock({
  environmentId,
  projectId,
  item,
  onStart,
  cardOffersStart = false,
  pending,
  setPending,
  error,
  setError,
  removeAllowed,
  remove,
  refreshSettings,
}: FactoryQueueProps & {
  readonly pending: "label" | "deliver" | "automatic" | null;
  readonly setPending: (pending: "label" | "deliver" | "automatic" | null) => void;
  readonly error: string | null;
  readonly setError: (error: string | null) => void;
  readonly removeAllowed: boolean;
  readonly remove: () => void;
  readonly refreshSettings: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const target = { environmentId, projectId, itemRef: item.ref };
  const { destination } = useFactoryDeliverState(target);
  const start = useFactoryStart();
  const read = useAtomCommand(factoryEnvironment.readSettings, { reportFailure: false });
  const save = useAtomCommand(factoryEnvironment.setSettings, { reportFailure: false });
  const settingsWritable = useAtomValue(
    factoryEnvironment.setSettings.permissionAtom(environmentId),
  );
  const project = useProjects().find(
    (candidate) => candidate.environmentId === environmentId && candidate.id === projectId,
  );
  const upNext = useFactoryUpNext(settingsWritable ? [{ environmentId, projectId }] : []);
  const list = upNext.find((entry) => entry.projectId === projectId);
  const deliverAllowed = factoryDeliverable({ ...destination, environmentId, itemRef: item.ref });

  const deliver = async () => {
    if (!(await confirmFactoryDeliver(item, gt`This item waits on you. Deliver anyway?`))) return;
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
    else refreshSettings();
  };

  return (
    <div className="space-y-2 text-sm">
      <p className="text-muted-foreground text-xs">
        {messages(FACTORY_QUEUE_TEXT.queuedOff)}{" "}
        <FactorySettingsLink
          environmentId={environmentId}
          projectId={projectId}
          section="factory-pipeline"
          text
        />
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {deliverAllowed && !cardOffersStart ? (
          <Button size="xs" disabled={pending !== null} onClick={() => void deliver()}>
            {messages(
              pending === "deliver" ? FACTORY_QUEUE_TEXT.delivering : FACTORY_QUEUE_TEXT.deliverNow,
            )}
          </Button>
        ) : null}
        {settingsWritable ? (
          <Button
            size="xs"
            variant="outline"
            disabled={pending !== null}
            onClick={() => void turnOnAutomatic()}
          >
            {messages(
              pending === "automatic"
                ? FACTORY_QUEUE_TEXT.turningOnAutomatic
                : FACTORY_QUEUE_TEXT.turnOnAutomatic,
            )}
          </Button>
        ) : null}
        {removeAllowed ? (
          <Button size="xs" variant="outline" disabled={pending !== null} onClick={remove}>
            {messages(
              pending === "label" ? FACTORY_QUEUE_TEXT.removing : FACTORY_QUEUE_TEXT.remove,
            )}
          </Button>
        ) : null}
      </div>
      {settingsWritable && project !== undefined ? (
        <p className="text-muted-foreground text-xs">
          {factoryAutomaticStartScope(
            {
              project: project.title,
              // An unread source makes the count a floor, and with no rows an unknown.
              queued:
                list === undefined || (list.unread && list.rows.length === 0)
                  ? null
                  : list.rows.length,
              more: list?.more === true || list?.unread === true,
            },
            messages,
          )}
        </p>
      ) : null}
      {error !== null ? <FdInlineError>{error}</FdInlineError> : null}
    </div>
  );
}
