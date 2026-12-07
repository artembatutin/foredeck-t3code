import type { FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { workItemLinkTarget } from "@t3tools/client-runtime/fd/work-management";

import type { MessageResolver } from "../../i18n/messages";
import { formatElapsedDurationLabel } from "../../timestampFormat";

/**
 * Where a fleet row leads: its item in the Work page, in the delivery's own project, through the
 * search Work's page already reads, so Work needs nothing from Factory.
 */
export const factoryFleetRowTarget = (
  row: Pick<FactoryFleetRow, "environmentId" | "projectId" | "itemRef">,
) =>
  workItemLinkTarget({
    environmentId: row.environmentId,
    projectId: row.projectId,
    ref: row.itemRef,
  });

/** One part of a fleet row's meta line; the elapsed part carries its start for a `<time>`. */
export type FactoryFleetMetaPart =
  | { readonly kind: "project" | "environment" | "stage"; readonly text: string }
  | { readonly kind: "elapsed"; readonly text: string; readonly startedAt: string }
  | { readonly kind: "reason"; readonly text: string };

/**
 * A fleet row's meta line, in order: its project, the server's label when given, its stage once
 * one started, how long it has run, and why it waits on its owner or for a slot; for a pull
 * request waiting for its owner, the line its item's card shows.
 */
export const factoryFleetRowMeta = (
  row: Pick<FactoryFleetRow, "stage" | "startedAt" | "needsYou" | "capacityNote"> &
    Partial<Pick<FactoryFleetRow, "pullRequestLine">>,
  context: {
    readonly project: string;
    readonly environment: string | undefined;
    readonly nowMs: number;
    readonly resolve: MessageResolver;
  },
): ReadonlyArray<FactoryFleetMetaPart> => {
  const parts: Array<FactoryFleetMetaPart> = [{ kind: "project", text: context.project }];
  if (context.environment !== undefined) {
    parts.push({ kind: "environment", text: context.environment });
  }
  if (row.stage !== undefined) parts.push({ kind: "stage", text: row.stage });
  parts.push({
    kind: "elapsed",
    text: formatElapsedDurationLabel(row.startedAt, context.nowMs, context.resolve),
    startedAt: row.startedAt,
  });
  const reason = row.pullRequestLine ?? row.needsYou ?? row.capacityNote;
  if (reason !== undefined) parts.push({ kind: "reason", text: reason });
  return parts;
};

export { factoryFleetNotices, type FactoryFleetNotices } from "@t3tools/client-runtime/fd/factory";
