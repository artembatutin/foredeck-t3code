import { useAtomValue } from "@effect/atom-react";
import {
  createWorkCommands,
  createWorkEnvironmentAtoms,
  createWorkSupportAtom,
  parseWorkItemRouteRef,
  WORK_READ_SCOPE,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkComment,
  WorkManagementFeature,
  WorkManagementSupport,
} from "@t3tools/contracts/fd/work-management";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { useMemo } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom } from "../../state/server";
import { useEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { environmentShell } from "../../state/shell";
import { useWorkspaceEnvironments } from "../../state/workspace";

export const workEnvironment = createWorkEnvironmentAtoms(connectionAtomRuntime);
export const workCommands = createWorkCommands(connectionAtomRuntime);
export const workSupportAtom = createWorkSupportAtom(environmentServerConfigsAtom);

const shellsKnownAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => Option.isSome(get(environmentShell.stateValueAtom(environmentId)).snapshot)),
);
const SHELLS_UNKNOWN = Atom.make(false);

/**
 * Whether the environment's thread shells are read, from its cache or its server. Until then a
 * linked thread looks missing, so nothing is said about what an item waits on.
 */
export function useWorkShellsKnown(environmentId: EnvironmentId | undefined): boolean {
  return useAtomValue(
    environmentId === undefined ? SHELLS_UNKNOWN : shellsKnownAtom(environmentId),
  );
}

export function useWorkSupport(): ReadonlyMap<EnvironmentId, WorkManagementSupport> {
  return useAtomValue(workSupportAtom);
}

/** Environments that advertise Work and that this device may read Work on. */
export function useReadableWorkEnvironments(): ReadonlyArray<EnvironmentId> {
  const support = useWorkSupport();
  const environments = useMemo(
    () => [...support.keys()].sort().map((environmentId) => ({ environmentId })),
    [support],
  );
  const readable = useEnvironmentsWithScope(environments, WORK_READ_SCOPE);
  return useMemo(
    () =>
      environments
        .map(({ environmentId }) => environmentId)
        .filter((environmentId) => readable.has(environmentId)),
    [environments, readable],
  );
}

/** Whether a passive surface (a thread row) may show Work for this environment. */
export function useWorkReadable(environmentId: EnvironmentId | null): boolean {
  const support = useWorkSupport();
  const permitted = useEnvironmentScope(environmentId, WORK_READ_SCOPE);
  return environmentId !== null && support.has(environmentId) && permitted;
}

const DENIED_ATOM = Atom.make(false);

/**
 * Whether a Work write can run now: the environment advertises the feature, this device holds
 * the command's grant (rechecked on execution) and the environment is connected. There is no
 * offline outbox for Work, so every write control is gated on this.
 */
export function useWorkWritable(
  environmentId: EnvironmentId | null,
  command: { readonly permissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean> },
  feature: WorkManagementFeature,
): boolean {
  const support = useWorkSupport();
  const environments = useWorkspaceEnvironments();
  const permitted = useAtomValue(
    environmentId === null ? DENIED_ATOM : command.permissionAtom(environmentId),
  );
  return (
    environmentId !== null &&
    permitted &&
    environments.some(
      (environment) =>
        environment.environmentId === environmentId && environment.connectionState === "connected",
    ) &&
    support.get(environmentId)?.features.has(feature) === true
  );
}

/** The route params that name one Work item; every item sheet takes them. */
export type WorkItemParams = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly sourceId: string;
  readonly itemId: string;
};

/** The item a route names, read through the shared detail query its screen and sheets use. */
export function useWorkItem(params: WorkItemParams) {
  const ref = parseWorkItemRouteRef(params);
  const query = useEnvironmentQuery(
    ref === undefined
      ? null
      : workEnvironment.detail({ environmentId: params.environmentId, input: { ref } }),
  );
  return { ref, query, item: query.data };
}

/** The older comments an item's screen loaded, oldest first, and where the next page starts. */
export interface WorkOlderComments {
  readonly comments: ReadonlyArray<WorkComment>;
  readonly cursor: string | undefined;
}

/**
 * An item's loaded older comments, shared by its screen and the comment sheet that edits one, since
 * no refresh reads them again. Dropped once neither is open, so another visit starts at the latest.
 */
export const workOlderCommentsAtom = Atom.family((_key: string) =>
  Atom.make<WorkOlderComments | null>(null),
);

export const workOlderCommentsKey = (params: WorkItemParams): string =>
  `${params.environmentId}\u0000${params.sourceId}\u0000${params.itemId}`;
