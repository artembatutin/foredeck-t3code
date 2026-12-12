import type { FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { workItemLinkTarget } from "@t3tools/client-runtime/fd/work-management";
import { msg } from "gt-react";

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

/** One part of a fleet row's meta line; the elapsed part carries what it counts from for a `<time>`. */
export type FactoryFleetMetaPart =
  | { readonly kind: "project" | "environment" | "stage"; readonly text: string }
  | { readonly kind: "elapsed"; readonly text: string; readonly since: string }
  | { readonly kind: "reason"; readonly text: string };

type FleetRowFacts = Pick<
  FactoryFleetRow,
  | "stage"
  | "stages"
  | "stageStartedAt"
  | "deliveryStatus"
  | "startedAt"
  | "updatedAt"
  | "needsYou"
  | "capacityNote"
> &
  Partial<Pick<FactoryFleetRow, "pullRequestLine">>;

/** The step of its pipeline a delivery is at, or blocked at; undefined before one starts. */
const atStep = (row: Pick<FactoryFleetRow, "stages">) =>
  row.stages.find((step) => step.state === "current" || step.state === "failed");

/** The current stage by the name its strip gives it, else the server's stage name. */
const stageName = (row: Pick<FactoryFleetRow, "stage" | "stages">) =>
  atStep(row)?.label ?? row.stage;

/** A row's badge: a running delivery's current stage, where every other keeps its status word. */
export const factoryFleetRowPresentation = (
  row: Pick<FactoryFleetRow, "presentation" | "deliveryStatus" | "stage" | "stages">,
): FactoryFleetRow["presentation"] => {
  if (row.deliveryStatus !== "running" || row.presentation.tone !== "working") {
    return row.presentation;
  }
  const word = stageName(row);
  return word === undefined ? row.presentation : { ...row.presentation, word };
};

const ERROR_TAG = /[A-Z][a-zA-Z]+Error/;

/**
 * A block reason as a sentence a person reads: a parenthesised error tag after a sentence is
 * dropped, and a reason that is little more than a tag says which stage failed and where to look.
 */
export const factoryFleetRowReason = (
  reason: string,
  stage: string | undefined,
  resolve: MessageResolver,
): string => {
  if (!ERROR_TAG.test(reason)) return reason;
  const said = reason
    .replace(/\s*\(\s*[A-Z][a-zA-Z]+Error\s*\)/g, "")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
  if (!ERROR_TAG.test(said) && said.split(/\s+/).filter((word) => /[a-z]/.test(word)).length >= 3) {
    return said;
  }
  return stage === undefined
    ? resolve(msg`A step failed. Open the item for details.`)
    : resolve(msg`${{ stage }} failed. Open the item for details.`);
};

/** What a row's time counts from: when it blocked, else when its newest stage attempt started. */
export const factoryFleetRowSince = (
  row: Pick<FactoryFleetRow, "deliveryStatus" | "updatedAt" | "stageStartedAt" | "startedAt">,
) => (row.deliveryStatus === "blocked" ? row.updatedAt : (row.stageStartedAt ?? row.startedAt));

/**
 * A fleet row's meta line, in order: its project, the server's label when given, its current stage
 * by its strip's name, how long that stage has run or, blocked, how long it has been blocked, and
 * why it waits on its owner or for a slot; for a pull request waiting for its owner, the line its
 * item's card shows. A blocked delivery last changed when it blocked.
 */
export const factoryFleetRowMeta = (
  row: FleetRowFacts,
  context: {
    readonly project: string;
    readonly environment: string | undefined;
    readonly nowMs: number;
    readonly resolve: MessageResolver;
  },
): ReadonlyArray<FactoryFleetMetaPart> => {
  const { resolve } = context;
  const parts: Array<FactoryFleetMetaPart> = [{ kind: "project", text: context.project }];
  if (context.environment !== undefined) {
    parts.push({ kind: "environment", text: context.environment });
  }
  const stage = stageName(row);
  if (stage !== undefined) parts.push({ kind: "stage", text: stage });
  const blocked = row.deliveryStatus === "blocked";
  const since = factoryFleetRowSince(row);
  const elapsed = formatElapsedDurationLabel(since, context.nowMs, resolve);
  parts.push({
    kind: "elapsed",
    text: blocked ? resolve(msg`blocked ${{ elapsed }}`) : elapsed,
    since,
  });
  const reason = row.pullRequestLine ?? row.needsYou ?? row.capacityNote;
  if (reason !== undefined) {
    parts.push({ kind: "reason", text: factoryFleetRowReason(reason, stage, resolve) });
  }
  return parts;
};

export { factoryFleetNotices, type FactoryFleetNotices } from "@t3tools/client-runtime/fd/factory";
