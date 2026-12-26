import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as AcpRegistrySupport from "../../server/AcpRegistrySupport.ts";
import * as AcpRegistryRuntimeCoordinator from "../../server/AcpRegistryRuntimeCoordinator.ts";
import { DEFAULT_DEVIN_SETTINGS } from "../devin/index.ts";
import { DevinAdapterDriver } from "./adapter.ts";
import * as DateTime from "effect/DateTime";
import * as Stream from "effect/Stream";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";

const layerInfrastructure = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  AcpRegistryRuntimeCoordinator.layer,
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
  McpProviderSessions.layer,
  TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
  Layer.succeed(
    ProviderEventLoggers.ProviderEventLoggers,
    ProviderEventLoggers.NoOpProviderEventLoggers,
  ),
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Local CLI setup must not fetch the registry")),
  ),
);
const layerTest = AcpRegistrySupport.layerFromHost.pipe(Layer.provideMerge(layerInfrastructure));

const WARNING =
  "Warning: Connected Connectors could not be loaded; existing local and self-hosted MCP servers remain available.";
const REFUSAL =
  "Error: Execution failed: 400 no model endpoints available given user constraints (Request ID: 4f1c2a9e)";

/** Runs one turn through the Devin driver against a CLI that replies with `chunks`, then ends. */
const runDevinTurn = (chunks: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "foredeck-devin-refusal-" });
    const commandPath = writeFakeCli({
      directory: cwd,
      name: "devin-refusal",
      source: `
      const chunks = ${JSON.stringify(chunks)};
      const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
      (await import("node:readline")).createInterface({input: process.stdin}).on("line", (line) => {
        const request = JSON.parse(line);
        if (!Object.hasOwn(request, "id")) return;
        let result = {};
        switch (request.method) {
          case "initialize": result = {protocolVersion: 1, agentCapabilities: {}, agentInfo: {name: "devin", version: "1"}}; break;
          case "session/new": result = {sessionId: "refusal-session"}; break;
          case "session/prompt":
            for (const text of chunks) {
              send({jsonrpc: "2.0", method: "session/update", params: {sessionId: "refusal-session", update: {sessionUpdate: "agent_message_chunk", content: {type: "text", text}}}});
            }
            result = {stopReason: "end_turn"}; break;
        }
        send({jsonrpc: "2.0", id: request.id, result});
      });
    `,
    });
    const instanceId = ProviderInstanceId.make("devin-refusal-test");
    const threadId = ThreadId.make("devin-refusal-thread");
    const adapter = yield* DevinAdapterDriver.create({
      instanceId,
      displayName: undefined,
      enabled: true,
      environment: [],
      config: { ...DEFAULT_DEVIN_SETTINGS, commandPath },
    });
    const modelSelection = { instanceId, model: "default" };
    const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
      runtimeMode: "approval-required",
      interactionMode: "default",
      cwd,
    });
    const runtime = yield* adapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make("devin-refusal-session"),
      modelSelection,
      runtimePolicy,
    });
    const providerThread = yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
    const now = yield* DateTime.now;
    yield* runtime.startTurn({
      appThread: {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId: ProjectId.make("devin-refusal-project"),
        title: "Refused model",
        providerInstanceId: instanceId,
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: providerThread.id,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
      threadId,
      runId: RunId.make("devin-refusal-run"),
      runOrdinal: 1,
      providerTurnOrdinal: 1,
      attemptId: RunAttemptId.make("devin-refusal-attempt"),
      rootNodeId: NodeId.make("devin-refusal-node"),
      providerThread,
      modelSelection,
      runtimePolicy,
      message: {
        createdBy: "user",
        creationSource: "web",
        messageId: MessageId.make("devin-refusal-message"),
        text: "Break this item down.",
        attachments: [],
      },
    });
    const events = yield* runtime.events.pipe(
      Stream.takeUntil((event) => event.type === "turn.terminal"),
      Stream.runCollect,
    );
    return events.find((event) => event.type === "turn.terminal");
  }).pipe(Effect.provide(layerTest), Effect.scoped);

it.live("ends a Devin turn of only refusal lines as a provider failure", () =>
  Effect.gen(function* () {
    expect(yield* runDevinTurn([WARNING, REFUSAL])).toMatchObject({
      status: "failed",
      failure: { class: "provider_error", code: "400" },
    });
  }),
);

it.live("completes a Devin turn whose reply only quotes the refusal", () =>
  Effect.gen(function* () {
    expect(
      yield* runDevinTurn([`The earlier run printed "${REFUSAL}"; this one finished.`]),
    ).toMatchObject({ status: "completed" });
  }),
);
