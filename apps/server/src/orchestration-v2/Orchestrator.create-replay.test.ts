import { assert, it } from "@effect/vitest";
import { CommandId, EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by lifecycle tests"),
} as ProviderAdapter.ProviderAdapter["Service"];
const seedProject = (input: {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly defaultModelSelection: ModelSelection | null;
  readonly createdAt: string;
}) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`seed:${input.projectId}`),
      aggregateKind: "project",
      aggregateId: input.projectId,
      occurredAt: input.createdAt,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: input.projectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
        defaultModelSelection: input.defaultModelSelection,
        scripts: [],
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      },
    }),
  );

const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.merge(
  ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "thread-create-replay" },
    ProviderAdapterRegistry.layerSingle(orchestrationAdapter),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

it.effect(
  "leaves an archived thread archived when its create replays, until it is unarchived",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-layer-archived-create");
      const projectId = ProjectId.make("runtime-layer-archived-create-project");
      yield* seedProject({
        projectId,
        title: "Archived create",
        workspaceRoot: process.cwd(),
        defaultModelSelection: null,
        createdAt: "2026-10-31T00:00:00.000Z",
      });
      const commandId = CommandId.make("create:runtime-layer-archived-create");
      const create = orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId,
        threadId,
        projectId,
        title: "Archived create",
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const where = Effect.gen(function* () {
        const active = yield* orchestrator.getShellSnapshot({ location: "active" });
        const archive = yield* orchestrator.getShellSnapshot({ location: "archive" });
        return {
          active: active.threads.some((thread) => thread.id === threadId),
          archived: archive.archivedThreads.some((thread) => thread.id === threadId),
        };
      });

      const created = yield* create;
      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("runtime-layer-archived-create-archive"),
        threadId,
      });
      assert.deepEqual(yield* where, { active: false, archived: true });

      // Accepted, so a client sees success, yet nothing brings the thread back.
      const replayed = yield* create;
      assert.equal(replayed.sequence, created.sequence);
      assert.deepEqual(yield* where, { active: false, archived: true });

      yield* orchestrator.dispatch({
        type: "thread.unarchive",
        commandId: CommandId.make("runtime-layer-archived-create-unarchive"),
        threadId,
      });
      assert.deepEqual(yield* where, { active: true, archived: false });
    }).pipe(Effect.provide(layerTest)),
);

it.effect("recovers a rejected thread.create only under the next command id, creating once", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const projectId = ProjectId.make("runtime-layer-rejected-create-project");
    const threadId = ThreadId.make("runtime-layer-rejected-create");
    const occurredAt = "2026-10-31T00:00:00.000Z";
    // A project of several repositories refuses a create that names a worktree.
    yield* projects.apply({
      sequence: 1,
      eventId: EventId.make("rejected-create-project"),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: "Several repositories",
        workspaceRoot: process.cwd(),
        repositories: [
          { id: "original", name: "Original", rootPath: process.cwd() },
          { id: "additional", name: "Additional", rootPath: "/additional" },
        ],
        defaultModelSelection: null,
        scripts: [],
        createdAt: occurredAt,
        updatedAt: occurredAt,
      },
    });
    const create = (commandId: CommandId, worktreePath: string | null) =>
      orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId,
        threadId,
        projectId,
        title: "Created once",
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath,
      });
    const createdBy = (commandId: CommandId) =>
      eventSink.readByCommandId({ commandId }).pipe(
        Stream.runCollect,
        Effect.map((stored) =>
          Array.from(stored).filter(({ event }) => event.type === "thread.created"),
        ),
      );
    const firstId = CommandId.make("create:runtime-layer-rejected-create");
    const nextId = CommandId.make("create:runtime-layer-rejected-create:2");

    const refused = yield* create(firstId, "/worktree").pipe(Effect.flip);
    assert.equal(refused._tag, "OrchestratorDispatchError");

    // The cause is gone, but the receipt refuses this id before anything is attempted.
    const stillRefused = yield* create(firstId, null).pipe(Effect.flip);
    assert.equal(stillRefused._tag, "OrchestratorCommandPreviouslyRejectedError");
    assert.deepEqual(yield* createdBy(firstId), []);

    const accepted = yield* create(nextId, null);
    assert.lengthOf(yield* createdBy(nextId), 1);

    // A client that missed the acknowledgement replays that id and creates nothing new.
    const replayed = yield* create(nextId, null);
    assert.equal(replayed.sequence, accepted.sequence);
    assert.lengthOf(yield* createdBy(nextId), 1);
    const firstStillRefused = yield* create(firstId, null).pipe(Effect.flip);
    assert.equal(firstStillRefused._tag, "OrchestratorCommandPreviouslyRejectedError");
  }).pipe(Effect.provide(layerTest)),
);
