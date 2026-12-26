import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "../../state/runtime.ts";

/** How often an open diff asks whether SonarQube analysed again; the server answers from memory. */
const ANNOTATIONS_REFRESH_MS = 60_000;

/**
 * Code quality reads for one client. `refreshTrigger` is the app's pull request refresh signal,
 * so annotations follow the same events its checks do. Reads stay out of the client-guarded
 * scope map; the server authorizes them.
 */
export function createCodeQualityEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  options: {
    readonly refreshTrigger?: (target: {
      readonly environmentId: EnvironmentId;
    }) => Atom.Atom<unknown> | undefined;
  } = {},
) {
  const refreshTrigger = options.refreshTrigger;
  return {
    connection: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:code-quality:connection",
      tag: WS_METHODS.codeQualityConnectionGet,
      staleTimeMs: 30_000,
    }),
    annotations: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:code-quality:annotations",
      tag: WS_METHODS.codeQualityAnnotations,
      staleTimeMs: 30_000,
      refreshIntervalMs: ANNOTATIONS_REFRESH_MS,
      ...(refreshTrigger === undefined ? {} : { refreshTrigger }),
    }),
  };
}

/**
 * Code quality writes, one at a time per environment, each rechecked against the destination's
 * grants by `permissionAtom`. Describing an issue is a read, run on demand like a command.
 */
export function createCodeQualityCommands<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const serialPerEnvironment = {
    mode: "serial",
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  } as const;
  const command = <
    Tag extends
      | typeof WS_METHODS.codeQualityConnectionSave
      | typeof WS_METHODS.codeQualityConnectionRemove
      | typeof WS_METHODS.codeQualityConnectionTest
      | typeof WS_METHODS.codeQualityIssuesTriage
      | typeof WS_METHODS.codeQualityIssuesDescribe,
  >(
    label: string,
    tag: Tag,
  ) =>
    createEnvironmentRpcCommand(runtime, {
      label: `environment-data:code-quality:${label}`,
      tag,
      scheduler,
      concurrency: serialPerEnvironment,
    });
  return {
    saveConnection: command("save-connection", WS_METHODS.codeQualityConnectionSave),
    removeConnection: command("remove-connection", WS_METHODS.codeQualityConnectionRemove),
    testConnection: command("test-connection", WS_METHODS.codeQualityConnectionTest),
    triage: command("triage", WS_METHODS.codeQualityIssuesTriage),
    describeIssue: command("describe-issue", WS_METHODS.codeQualityIssuesDescribe),
  };
}
