import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { managedRuntimeModeCeilingMessage } from "@t3tools/contracts/managedPolicy";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isRuntimeModeAbove, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { RepositorySet, resolveRuntimeWorkspace } from "../fd/multirepo/index.ts";

export class RuntimePolicyResolveError extends Schema.TaggedError<RuntimePolicyResolveError>()(
  "RuntimePolicyResolveError",
  {
    projectId: ProjectId,
    providerInstanceId: ProviderInstanceId,
    cause: Schema.optional(Schema.Defect()),
    detail: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    if (this.detail !== undefined) return this.detail;
    return `Failed to resolve runtime policy for provider instance ${this.providerInstanceId} in project ${this.projectId}.`;
  }
}

/**
 * A turn would start in a mode above the policy's ceiling. The orchestrator refuses those when
 * they are dispatched; this catches the ones it never saw, such as a run resumed after a restart
 * on a thread whose mode predates the policy.
 */
export class RuntimePolicyAboveCeilingError extends Schema.TaggedError<RuntimePolicyAboveCeilingError>()(
  "RuntimePolicyAboveCeilingError",
  {
    threadId: ThreadId,
    runtimeMode: RuntimeMode,
    maxRuntimeMode: RuntimeMode,
    organization: Schema.String,
  },
) {
  override get message(): string {
    return `${managedRuntimeModeCeilingMessage(this.organization, this.maxRuntimeMode)} Switch this thread's mode to continue.`;
  }
}

export const isRuntimePolicyAboveCeilingError = Schema.is(RuntimePolicyAboveCeilingError);

export const RuntimePolicyV2Error = Schema.Union([
  RuntimePolicyResolveError,
  RuntimePolicyAboveCeilingError,
]);
export type RuntimePolicyV2Error = typeof RuntimePolicyV2Error.Type;

export const RuntimePolicyV2Override = Schema.Struct({
  cwd: Schema.optional(Schema.String),
  approvalPolicy: Schema.optional(Schema.Unknown),
  sandboxPolicy: Schema.optional(Schema.Unknown),
  reasoningEffort: Schema.optional(Schema.String),
});
export type RuntimePolicyV2Override = typeof RuntimePolicyV2Override.Type;

export interface RuntimePolicyV2Shape {
  readonly resolve: (input: {
    readonly thread: OrchestrationV2AppThread;
    readonly modelSelection: ModelSelection;
    readonly includeWorkspace?: boolean;
  }) => Effect.Effect<ProviderAdapter.ProviderAdapterRuntimePolicy, RuntimePolicyV2Error>;
}

export class RuntimePolicyV2 extends Context.Service<RuntimePolicyV2, RuntimePolicyV2Shape>()(
  "t3/orchestration-v2/RuntimePolicy/RuntimePolicyV2",
) {}

/**
 * The mode a provider runs a thread in. A mode the provider does not offer
 * (a thread set before it stopped offering it, or a stale client) runs in
 * Supervised when available, otherwise its first advertised mode. Remote
 * providers may offer only Full access in their hosted workspace.
 */
export function providerRuntimeMode(
  runtimeMode: RuntimeMode,
  supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined,
): RuntimeMode {
  return supportedRuntimeModes === undefined ||
    supportedRuntimeModes.length === 0 ||
    supportedRuntimeModes.includes(runtimeMode)
    ? runtimeMode
    : supportedRuntimeModes.includes("approval-required")
      ? "approval-required"
      : (supportedRuntimeModes[0] ?? "approval-required");
}

const refuseAboveCeiling = (
  managedPolicy: ServerSettings.ServerSettingsService["Service"]["managedPolicy"],
  thread: OrchestrationV2AppThread,
) => {
  const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
  return managedPolicy !== undefined &&
    maxRuntimeMode !== undefined &&
    isRuntimeModeAbove(thread.runtimeMode, maxRuntimeMode)
    ? Effect.fail(
        new RuntimePolicyAboveCeilingError({
          threadId: thread.id,
          runtimeMode: thread.runtimeMode,
          maxRuntimeMode,
          organization: managedPolicy.organization,
        }),
      )
    : Effect.void;
};

/** Lays the policy's ceiling over another runtime policy, as `layerFromProjectStore` does. */
export const layerEnforcingCeiling: Layer.Layer<
  RuntimePolicyV2,
  never,
  RuntimePolicyV2 | ServerSettings.ServerSettingsService
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const base = yield* RuntimePolicyV2;
    const { managedPolicy } = yield* ServerSettings.ServerSettingsService;
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolveWithinCeiling")(function* (input) {
        yield* refuseAboveCeiling(managedPolicy, input.thread);
        return yield* base.resolve(input);
      }),
    });
  }),
);

export const layerFromProjectStore: Layer.Layer<
  RuntimePolicyV2,
  never,
  | ProjectStore.ProjectStoreV2
  | ProviderInstanceRegistry.ProviderInstanceRegistry
  | RepositorySet.RepositorySet
  | ServerSettings.ServerSettingsService
  | WorkspaceFolders.WorkspaceFolders
  | AgentSourceControlEnvironment.AgentSourceControlEnvironment
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const agentEnvironment = yield* AgentSourceControlEnvironment.AgentSourceControlEnvironment;
    const repositories = yield* RepositorySet.RepositorySet;
    const workspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;
    const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    // The same ceiling the orchestrator enforces, fixed for the server's life.
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const { managedPolicy } = serverSettings;
    const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolve")(function* (input) {
        yield* refuseAboveCeiling(managedPolicy, input.thread);
        const instance = yield* providerInstances.getInstance(input.modelSelection.instanceId);
        const supportedRuntimeModes =
          instance === undefined
            ? undefined
            : (yield* instance.snapshot.getSnapshot).supportedRuntimeModes;
        // The turn can still run in its own cwd, as a single-folder thread does.
        const trackedFolders = Effect.suspend(() =>
          workspaceFolders.forThread({
            projectId: input.thread.projectId,
            worktreePath: input.thread.worktreePath,
          }),
        ).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not resolve the thread's tracked folders.", cause).pipe(
              Effect.as(undefined),
            ),
          ),
          Effect.map((workspace) =>
            workspace === undefined || workspace.folders.length === 0 ? {} : { workspace },
          ),
        );
        // A GitHub token set on the provider instance itself names who that agent is.
        const checkoutEnvironment = (cwd: string) =>
          serverSettings.getSettings.pipe(
            Effect.map((settings) =>
              (settings.providerInstances[input.modelSelection.instanceId]?.environment ?? []).some(
                (variable) => variable.name === "GH_TOKEN" || variable.name === "GITHUB_TOKEN",
              ),
            ),
            Effect.orElseSucceed(() => false),
            Effect.flatMap((instanceSetsToken) =>
              instanceSetsToken ? Effect.succeed({}) : agentEnvironment.forCheckout(cwd),
            ),
            Effect.map((environment) =>
              Object.keys(environment).length === 0 ? {} : { environment },
            ),
          );
        if (input.thread.workspaceBinding !== undefined) {
          const binding = input.thread.workspaceBinding;
          const workspace = yield* Effect.gen(function* () {
            if (
              RepositorySet.isMultiRepo(binding.repositories) &&
              supportedRuntimeModes !== undefined &&
              supportedRuntimeModes.length > 0 &&
              !supportedRuntimeModes.includes(input.thread.runtimeMode)
            )
              return yield* new RuntimePolicyResolveError({
                projectId: input.thread.projectId,
                providerInstanceId: input.modelSelection.instanceId,
                detail:
                  "The selected permission mode is unavailable for this multi-repository provider. Choose a supported mode.",
              });
            const capabilities =
              RepositorySet.isMultiRepo(binding.repositories) && instance !== undefined
                ? yield* instance.orchestrationAdapter.getCapabilities()
                : undefined;
            return yield* resolveRuntimeWorkspace({
              binding,
              worktreePath: input.thread.worktreePath,
              runtimeMode: input.thread.runtimeMode,
              capabilities,
            });
          }).pipe(
            Effect.provideService(RepositorySet.RepositorySet, repositories),
            Effect.mapError(
              (cause) =>
                new RuntimePolicyResolveError({
                  projectId: input.thread.projectId,
                  providerInstanceId: input.modelSelection.instanceId,
                  detail: cause.message,
                  cause,
                }),
            ),
          );
          return ProviderAdapter.ProviderAdapterRuntimePolicy.make({
            runtimeMode: RepositorySet.isMultiRepo(binding.repositories)
              ? input.thread.runtimeMode
              : providerRuntimeMode(input.thread.runtimeMode, supportedRuntimeModes),
            interactionMode: input.thread.interactionMode,
            ...workspace,
            ...(maxRuntimeMode === undefined ? {} : { maxRuntimeMode }),
            ...(input.includeWorkspace === false
              ? {}
              : {
                  ...(RepositorySet.isMultiRepo(binding.repositories) ? {} : yield* trackedFolders),
                  ...(yield* checkoutEnvironment(workspace.cwd)),
                }),
          });
        }
        const cwd =
          input.thread.worktreePath ??
          (yield* projects.get(input.thread.projectId).pipe(
            Effect.mapError(
              (cause) =>
                new RuntimePolicyResolveError({
                  projectId: input.thread.projectId,
                  providerInstanceId: input.modelSelection.instanceId,
                  cause,
                }),
            ),
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.fail(
                    new RuntimePolicyResolveError({
                      projectId: input.thread.projectId,
                      providerInstanceId: input.modelSelection.instanceId,
                      cause: "Project not found.",
                    }),
                  ),
                onSome: (project) => Effect.succeed(project.workspaceRoot),
              }),
            ),
          ));
        const policy = {
          runtimeMode: providerRuntimeMode(input.thread.runtimeMode, supportedRuntimeModes),
          interactionMode: input.thread.interactionMode,
          cwd,
          ...(maxRuntimeMode === undefined ? {} : { maxRuntimeMode }),
        };
        if (input.includeWorkspace === false)
          return ProviderAdapter.ProviderAdapterRuntimePolicy.make(policy);
        const [workspace, environment] = yield* Effect.all(
          [trackedFolders, checkoutEnvironment(cwd)],
          { concurrency: 2 },
        );
        return ProviderAdapter.ProviderAdapterRuntimePolicy.make({
          ...policy,
          ...workspace,
          ...environment,
        });
      }),
    });
  }),
);

export function layerWithOverride(
  override: RuntimePolicyV2Override,
): Layer.Layer<RuntimePolicyV2, never, RuntimePolicyV2> {
  return Layer.effect(
    RuntimePolicyV2,
    Effect.gen(function* () {
      const base = yield* RuntimePolicyV2;
      return {
        resolve: (input) =>
          base.resolve(input).pipe(
            Effect.flatMap((policy) => {
              if (
                RepositorySet.isMultiRepo(policy.repositories) &&
                ((override.cwd !== undefined && override.cwd !== policy.cwd) ||
                  override.sandboxPolicy !== undefined)
              )
                return Effect.fail(
                  new RuntimePolicyResolveError({
                    projectId: input.thread.projectId,
                    providerInstanceId: input.modelSelection.instanceId,
                    detail:
                      "A multi-repository thread's directories and sandbox roots cannot be overridden.",
                  }),
                );
              return Effect.succeed(
                ProviderAdapter.ProviderAdapterRuntimePolicy.make({
                  ...policy,
                  ...(override.cwd === undefined ? {} : { cwd: override.cwd }),
                  ...(override.approvalPolicy === undefined
                    ? {}
                    : { approvalPolicy: override.approvalPolicy }),
                  ...(override.sandboxPolicy === undefined
                    ? {}
                    : { sandboxPolicy: override.sandboxPolicy }),
                  ...(override.reasoningEffort === undefined
                    ? {}
                    : { reasoningEffort: override.reasoningEffort }),
                }),
              );
            }),
          ),
      } satisfies RuntimePolicyV2Shape;
    }),
  );
}
