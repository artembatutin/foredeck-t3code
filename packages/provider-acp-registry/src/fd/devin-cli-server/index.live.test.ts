import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
/** DEVIN_CLI_LIVE=1 vp test run <this file>. Uses native sign-in, creates empty sessions, sends no prompt. */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";

import * as AcpRegistrySupport from "../../server/AcpRegistrySupport.ts";
import * as AcpRegistryRuntimeCoordinator from "../../server/AcpRegistryRuntimeCoordinator.ts";
import { DEFAULT_DEVIN_SETTINGS } from "../devin/index.ts";
import { DevinDriver } from "./index.ts";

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

const devinCommandPath = process.env.DEVIN_CLI_BIN ?? "devin";

it.live.skipIf(process.env.DEVIN_CLI_LIVE !== "1")(
  "discovers the installed CLI and opens a dedicated empty session",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "foredeck-local-agent-live-" });
      const instanceId = ProviderInstanceId.make("devin-live-test");
      const instance = yield* DevinDriver.create({
        instanceId,
        displayName: "CLI live test",
        enabled: true,
        environment: [],
        config: {
          ...DEFAULT_DEVIN_SETTINGS,
          commandPath: devinCommandPath,
        },
      });
      const firstCheck = yield* instance.snapshot.streamChanges.pipe(
        Stream.runHead,
        Effect.forkScoped({ startImmediately: true }),
      );
      const initial = Option.getOrThrow(yield* Fiber.join(firstCheck));
      expect(initial).toMatchObject({
        driver: "devin",
        installed: true,
        showInteractionModeToggle: false,
      });
      expect(initial.message).toBe(
        "Refresh this provider to discover commands and native sessions.",
      );
      expect(initial.models.some((model) => model.slug !== "default")).toBe(true);

      const snapshot = yield* instance.snapshot.refresh;
      yield* Effect.logInfo("Local CLI discovery", {
        version: snapshot.version,
        status: snapshot.status,
        message: snapshot.message,
      });
      expect(snapshot.version).toMatch(/^\d+\.\d+\.\d+/);
      expect(snapshot.nativeSessions?.canList).toBe(true);
      expect(snapshot.models.some((model) => model.slug !== "default")).toBe(true);

      const adapter = instance.orchestrationAdapter;
      if (!adapter) return yield* Effect.die("Dedicated CLI adapter missing");
      const threadId = ThreadId.make("devin-live-thread");
      const model = initial.models.find((candidate) => candidate.slug !== "default");
      if (!model) return yield* Effect.die("Native model catalog missing");
      const modelSelection = { instanceId, model: model.slug };
      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode: "approval-required",
        interactionMode: "default",
        cwd,
      });
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("devin-live-session"),
        modelSelection,
        runtimePolicy,
      });
      expect(runtime.providerSession).toMatchObject({
        driver: "devin",
        providerInstanceId: instanceId,
        status: "ready",
      });
      const nativeThread = yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
      expect(nativeThread.driver).toBe("devin");
      expect(nativeThread.nativeThreadRef).toBeTruthy();
      const coordinator = yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;
      const configuration = yield* coordinator.getLiveConfiguration(instanceId);
      expect(configuration).toMatchObject({ _tag: "Some", value: { currentModelId: model.slug } });
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  { timeout: 60_000 },
);
