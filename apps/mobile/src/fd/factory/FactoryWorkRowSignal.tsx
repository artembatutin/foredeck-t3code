import { useAtomValue } from "@effect/atom-react";
import {
  factoryWorkListGroupHint,
  factoryWorkRowLine,
  factoryWorkRowSignal,
} from "@t3tools/client-runtime/fd/factory";
import type { WorkListGroupHint } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef, WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useMessages } from "gt-react-native";
import type { ReactNode } from "react";

import { AppText as Text } from "../../components/ui/AppText";
import { useEnvironmentQuery } from "../../state/query";
import { factoryEnvironment, factoryFleetAtom, factoryFleetRowsAtom } from "./state";

/**
 * What a Work list row says of its item's delivery when that waits on the owner, in the Factory
 * list's needs-you style; nothing otherwise. Reads the active fleet itself, so a recycled row
 * repaints when a delivery changes. The app's Stack passes it to the Work list.
 */
export function FactoryWorkRowSignal({
  environmentId,
  item,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: { readonly ref: WorkItemRef };
}) {
  const messages = useMessages();
  const title = factoryWorkRowSignal(
    useAtomValue(factoryFleetRowsAtom),
    { environmentId, ref: item.ref },
    messages,
  );
  return title === null ? null : (
    <Text className="text-2xs font-t3-medium text-adaptive-amber-700-300" numberOfLines={1}>
      {title}
    </Text>
  );
}

/**
 * Whose move each listed Work item is by Factory, handed to `children` as one lookup for the
 * list's group headers, as web's list reads it. Reads the project's settings only while an item
 * carries the autopilot label.
 */
function FactoryWorkGroupHints({
  environmentId,
  projectId,
  items,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly items: ReadonlyArray<Pick<WorkItemSummary, "status" | "labels">>;
  readonly children: (
    hintOf: (
      item: Pick<WorkItemSummary, "ref" | "status" | "labels" | "held">,
    ) => WorkListGroupHint | null,
  ) => ReactNode;
}) {
  const fleet = useAtomValue(factoryFleetAtom);
  const rows = useAtomValue(factoryFleetRowsAtom);
  const fleetRead =
    (fleet.environments.find((entry) => entry.environmentId === environmentId)?.deliveries ??
      null) !== null;
  const queueable =
    fleetRead &&
    items.some((item) => item.status === "todo" && item.labels.includes(FACTORY_AUTOPILOT_LABEL));
  const settings = useEnvironmentQuery(
    queueable ? factoryEnvironment.settings({ environmentId, input: { projectId } }) : null,
  );
  return children((item) =>
    factoryWorkListGroupHint(rows, {
      environmentId,
      ref: item.ref,
      ...(fleetRead ? { queue: { item, settings: settings.data } } : {}),
    }),
  );
}

/**
 * What a Work row leads its meta with while its item's delivery waits on the owner: the owner's
 * ask, or that Factory stopped; see `factoryWorkRowLine`. Nothing otherwise.
 */
function FactoryWorkRowLine({
  environmentId,
  item,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: { readonly ref: WorkItemRef };
}) {
  const row = useAtomValue(factoryFleetRowsAtom).find(
    (entry) =>
      entry.environmentId === environmentId &&
      entry.itemRef.sourceId === item.ref.sourceId &&
      entry.itemRef.itemId === item.ref.itemId,
  );
  const line = row === undefined ? undefined : factoryWorkRowLine(row);
  return line === undefined || line === "" ? null : (
    <Text className="text-xs font-t3-medium text-foreground" numberOfLines={2}>
      {line}
    </Text>
  );
}

FactoryWorkRowSignal.GroupHints = FactoryWorkGroupHints;
FactoryWorkRowSignal.Line = FactoryWorkRowLine;
// The row's Factory status says what the queue label would.
FactoryWorkRowSignal.ownedLabels = [FACTORY_AUTOPILOT_LABEL] as ReadonlyArray<string>;
