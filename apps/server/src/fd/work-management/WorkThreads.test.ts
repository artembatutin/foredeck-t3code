/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthWorkReadScope,
  AuthWorkWriteScope,
} from "@t3tools/contracts/auth";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  WorkItemId,
  workItemScopeChanged,
  type WorkSourceConfig,
} from "@t3tools/contracts/fd/work-management";
import { FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as Factory from "../factory/index.ts";
import type { WorkActor } from "./authority.ts";
import * as WorkLinkStore from "./persistence/WorkLinkStore.ts";
import {
  fakeAdapter,
  jiraConfig,
  makeHarness,
  markdownConfig,
  owner,
  projectRow,
  threadShell,
} from "./testkit/fakes.ts";
import * as WorkService from "./WorkService.ts";
import * as WorkSyncReactor from "./sync/WorkSyncReactor.ts";
import { toWorkError } from "./errors.ts";
import * as WorkThreads from "./WorkThreads.ts";

const projectId = ProjectId.make("project-alpha");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };

const starter: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope, AuthOrchestrationOperateScope],
  label: "owner",
};

interface LaunchControl {
  readonly launched: Array<ThreadLaunch.ThreadLaunchInput>;
  /** Whether the item's link already existed when each launch ran. */
  readonly linkedBeforeLaunch: Array<boolean>;
  gate: Deferred.Deferred<void> | null;
  entered: Deferred.Deferred<void> | null;
  failNext: boolean;
  /** The next launch dies with a defect instead of a typed failure. */
  dieNext: boolean;
  /** Runs once the launched thread exists, as its first run ending during the launch would. */
  ended: ((threadId: ThreadId) => Effect.Effect<void>) | null;
}

const setup = (
  options: {
    readonly threadEnvMode?: "worktree";
    readonly noProjectModel?: boolean;
    readonly kind?: "markdown" | "github" | "jira";
    readonly turnedOff?: ProviderInstanceId;
    /** The project's checkout, and where new threads there start (Factory's branch settings). */
    readonly workspaceRoot?: string;
    readonly startBase?: Layer.Layer<never, never, SqlClient.SqlClient>;
  } = {},
) =>
  Effect.sync(() => {
    const kind = options.kind ?? "markdown";
    const markdown = fakeAdapter(
      kind,
      kind === "github" ? { mintId: String } : kind === "jira" ? { mintId: (n) => `ONE-${n}` } : {},
    );
    const harness = makeHarness([markdown.adapter]);
    harness.projects.set(projectId, {
      ...projectRow(projectId, options.workspaceRoot ?? "/projects/alpha"),
      defaultModelSelection: options.noProjectModel === true ? null : modelSelection,
      defaultThreadEnvMode: options.threadEnvMode ?? null,
    });
    const control: LaunchControl = {
      launched: [],
      linkedBeforeLaunch: [],
      gate: null,
      entered: null,
      failNext: false,
      dieNext: false,
      ended: null,
    };
    const launches = Layer.effect(
      ThreadLaunch.ThreadLaunchService,
      Effect.gen(function* () {
        const links = yield* WorkLinkStore.WorkLinkStore;
        return ThreadLaunch.ThreadLaunchService.of({
          checkWorktreeBase: () => Effect.void,
          launch: (input: ThreadLaunch.ThreadLaunchInput) =>
            Effect.gen(function* () {
              const linked = yield* links.listByThread(input.threadId!).pipe(Effect.orDie);
              control.linkedBeforeLaunch.push(linked.length > 0);
              control.launched.push(input);
              if (control.entered !== null) yield* Deferred.succeed(control.entered, undefined);
              if (control.gate !== null) yield* Deferred.await(control.gate);
              if (control.dieNext) {
                control.dieNext = false;
                return yield* Effect.die("launch defect");
              }
              if (control.failNext) {
                control.failNext = false;
                return yield* new ThreadLaunch.ThreadLaunchError({
                  operation: "create-thread",
                  commandId: input.commandId,
                  projectId: input.projectId,
                  cause: "boom",
                });
              }
              harness.threads.set(input.threadId!, threadShell(input.threadId!, projectId));
              if (control.ended !== null) yield* control.ended(input.threadId!);
              return {
                threadId: input.threadId!,
                resumed: false,
              } as ThreadLaunch.ThreadLaunchResult;
            }),
        } as unknown as ThreadLaunch.ThreadLaunchService["Service"]);
      }),
    );
    // The sync reactor beside it, with quiet event tails, for sweeps during a launch.
    const reactor = WorkSyncReactor.layer.pipe(
      Layer.provide(
        Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
          eventLogId: "test-log",
          holdsCursor: () => true,
          latestApplicationSequence: Effect.succeed(0),
          streamProjectedApplicationEvents: () => Stream.never,
        }),
      ),
      Layer.provide(Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never })),
    );
    const layer = Layer.mergeAll(WorkThreads.layer, reactor).pipe(
      Layer.provide(launches),
      Layer.provide(options.startBase ?? Layer.empty),
      Layer.provideMerge(harness.layer),
      Layer.provide(
        ServerSettings.layerTest(
          options.turnedOff === undefined
            ? {}
            : {
                projectSettingsOverrides: {
                  [projectId]: { providerInstances: { [options.turnedOff]: { enabled: false } } },
                },
              },
        ),
      ),
      Layer.provide(NodeServices.layer),
      Layer.provide(NodeCrypto.layer),
    );
    return { markdown, harness, control, layer };
  });

const createItem = Effect.gen(function* () {
  const work = yield* WorkService.WorkService;
  const source = yield* work.saveSource(owner, {
    projectId,
    label: "Tasks",
    config: markdownConfig("tasks"),
  });
  return yield* work.createItem(owner, { sourceId: source.sourceId, title: "Add Jira sync" });
});

const startInput = (ref: { readonly sourceId: string; readonly itemId: string }) =>
  ({
    ref: ref as never,
    creationSource: "web",
    mode: "implement",
    force: false,
  }) as const;

describe("WorkThreads.start", () => {
  it.effect("launches one thread for concurrent starts of one item", () =>
    Effect.gen(function* () {
      const { control, layer } = yield* setup();
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const item = yield* createItem;
        control.gate = yield* Deferred.make<void>();
        control.entered = yield* Deferred.make<void>();
        const input = {
          ref: item.ref,
          creationSource: "web",
          mode: "implement",
          force: false,
        } as const;
        const first = yield* Effect.forkChild(threads.start(starter, input));
        yield* Deferred.await(control.entered);
        const second = yield* Effect.forkChild(threads.start(starter, input));
        yield* Deferred.succeed(control.gate, undefined);
        const [a, b] = [yield* Fiber.join(first), yield* Fiber.join(second)];

        assert.strictEqual(control.launched.length, 1);
        assert.deepStrictEqual(control.linkedBeforeLaunch, [true]);
        assert.strictEqual(a.resumed, false);
        assert.deepStrictEqual(b, { threadId: a.threadId, resumed: true });
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("builds the launch from the item and moves a todo Markdown item to in progress", () =>
    Effect.gen(function* () {
      const { control, layer } = yield* setup({ threadEnvMode: "worktree" });
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        const item = yield* createItem;
        const threadId = ThreadId.make("client-thread");
        yield* threads.start(starter, {
          ref: item.ref,
          threadId,
          creationSource: "mobile",
          mode: "implement",
          prompt: "Focus on ADF.",
          force: false,
        });

        const launch = control.launched[0]!;
        assert.strictEqual(launch.threadId, threadId);
        assert.strictEqual(
          launch.commandId,
          `work-start:${item.ref.sourceId}:${item.ref.itemId}:${threadId}`,
        );
        assert.strictEqual(launch.title, `${item.key}: Add Jira sync`);
        assert.deepStrictEqual(launch.modelSelection, modelSelection);
        assert.strictEqual(launch.createdBy, "user");
        assert.strictEqual(launch.creationSource, "mobile");
        assert.deepStrictEqual(launch.workspaceStrategy, {
          type: "worktree",
          baseRef: "HEAD",
          branch: `feature/${item.ref.itemId}-add-jira-sync`,
          startFromOrigin: false,
        });
        assert.include(launch.initialMessage?.text ?? "", "Mode: implement.");
        assert.include(launch.initialMessage?.text ?? "", "Focus on ADF.");

        const detail = yield* work.getItem(owner, { ref: item.ref });
        assert.strictEqual(detail.status, "in_progress");
        const [link] = yield* links.listByThread(threadId);
        assert.strictEqual(link?.source, "started");
        assert.strictEqual(link?.snapshot.autoStarted, true);
        assert.strictEqual(link?.snapshot.mode, "implement");
        // Moving the item to in progress moved its revision, and is not a change of what it asks.
        assert.strictEqual(link?.snapshot.scopeFingerprint, detail.scopeFingerprint);
        assert.isFalse(workItemScopeChanged(detail.links[0]!, detail));
        // Work's own starts carry no origin, so clients keep offering the reverse prompts.
        assert.isNull(link?.origin);
        assert.notProperty(detail.links[0], "origin");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("starts a Break down thread in the project checkout without moving the item", () =>
    Effect.gen(function* () {
      const { control, layer } = yield* setup({ threadEnvMode: "worktree" });
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const work = yield* WorkService.WorkService;
        const item = yield* createItem;
        yield* threads.start(starter, {
          ref: item.ref,
          creationSource: "web",
          mode: "breakdown",
          workspaceStrategy: { type: "worktree" },
          force: false,
        });

        const launch = control.launched[0]!;
        assert.deepStrictEqual(launch.workspaceStrategy, { type: "root" });
        assert.include(launch.initialMessage?.text ?? "", "Mode: break down.");
        assert.strictEqual((yield* work.getItem(owner, { ref: item.ref })).status, "todo");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("gives a Break down the item template of the item's source", () =>
    Effect.gen(function* () {
      const { control, layer } = yield* setup();
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const work = yield* WorkService.WorkService;
        const source = yield* work.saveSource(owner, {
          projectId,
          label: "Tasks",
          config: {
            ...markdownConfig("tasks"),
            itemTemplate: "## Testing Notes",
          } as WorkSourceConfig,
        });
        const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Epic" });
        yield* threads.start(starter, {
          ref: item.ref,
          creationSource: "web",
          mode: "breakdown",
          force: false,
        });
        assert.include(
          control.launched[0]?.initialMessage?.text ?? "",
          "rather than inventing it.\n\n## Testing Notes",
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("names the Jira project's repositories, with their project titles, to Break down", () =>
    Effect.gen(function* () {
      const { control, harness, layer } = yield* setup({ kind: "jira" });
      const beta = ProjectId.make("project-beta");
      const gone = ProjectId.make("project-gone");
      harness.projects.set(projectId, { ...harness.projects.get(projectId)!, title: "Web app" });
      harness.projects.set(beta, { ...projectRow(beta, "/projects/beta"), title: "API server" });
      harness.projects.set(gone, projectRow(gone, "/projects/gone"));
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const work = yield* WorkService.WorkService;
        const save = (project: ProjectId, label: string) =>
          work.saveSource(owner, {
            projectId: project,
            label,
            config: { ...jiraConfig("ONE"), label } as WorkSourceConfig,
            apiToken: "token-1",
          });
        const web = yield* save(projectId, "repo-web");
        yield* save(beta, "repo-api");
        yield* save(gone, "repo-gone");
        harness.projects.delete(gone);
        const item = yield* work.createItem(owner, { sourceId: web.sourceId, title: "Epic" });
        yield* threads.start(starter, {
          ref: item.ref,
          creationSource: "web",
          mode: "breakdown",
          force: false,
        });
        assert.include(
          control.launched[0]?.initialMessage?.text ?? "",
          "this item's first:\n- repo-web: Web app\n- repo-api: API server\nGive each proposed item",
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each(["scope", "plan", "breakdown"] as const)(
    "leaves a todo Markdown item todo for a %s start",
    (mode) =>
      Effect.gen(function* () {
        const { control, layer } = yield* setup();
        yield* Effect.gen(function* () {
          const threads = yield* WorkThreads.WorkThreads;
          const work = yield* WorkService.WorkService;
          const links = yield* WorkLinkStore.WorkLinkStore;
          const item = yield* createItem;
          const threadId = ThreadId.make(`${mode}-thread`);
          yield* threads.start(starter, {
            ref: item.ref,
            threadId,
            creationSource: "web",
            mode,
            force: false,
          });

          assert.strictEqual(control.launched.length, 1);
          const detail = yield* work.getItem(owner, { ref: item.ref });
          assert.strictEqual(detail.status, "todo");
          const [link] = yield* links.listByThread(threadId);
          assert.strictEqual(link?.snapshot.mode, mode);
          assert.strictEqual(link?.snapshot.autoStarted, false);
          assert.strictEqual(link?.snapshot.status, "todo");
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("returns an open linked thread unless forced", () =>
    Effect.gen(function* () {
      const { control, layer } = yield* setup();
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const item = yield* createItem;
        const input = {
          ref: item.ref,
          creationSource: "web",
          mode: "implement",
          force: false,
        } as const;
        const first = yield* threads.start(starter, input);
        assert.deepStrictEqual(yield* threads.start(starter, input), {
          threadId: first.threadId,
          resumed: true,
        });
        // A result that waits on the owner stays through a start that only finds the open
        // thread; a new thread is their answer to it.
        const work = yield* WorkService.WorkService;
        const held = work.getItem(owner, { ref: item.ref }).pipe(Effect.map((read) => read.held));
        const endedAt = "2026-10-21T09:00:00.000Z";
        yield* work.holdThreadResult({
          ref: item.ref,
          threadId: first.threadId,
          runStatus: "failed",
          at: endedAt,
        });
        yield* threads.start(starter, input);
        assert.strictEqual((yield* held)?.outcome, "failed");
        const forced = yield* threads.start(starter, { ...input, force: true });
        assert.notStrictEqual(forced.threadId, first.threadId);
        assert.strictEqual(control.launched.length, 2);
        assert.isUndefined(yield* held);
        // A new thread whose first run ended while it launched keeps that run's result.
        control.ended = (threadId) =>
          work
            .holdThreadResult({ ref: item.ref, threadId, runStatus: "completed", at: endedAt })
            .pipe(Effect.orDie);
        yield* threads.start(starter, { ...input, force: true });
        assert.strictEqual((yield* held)?.outcome, "finished");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("launches its own thread beside threads linked by hand or by Factory", () =>
    Effect.gen(function* () {
      const { control, harness, layer } = yield* setup();
      const manual = ThreadId.make("thread-manual");
      const factory = ThreadId.make("thread-factory");
      harness.threads.set(manual, threadShell(manual, projectId));
      harness.threads.set(factory, threadShell(factory, projectId));
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const store = yield* WorkLinkStore.WorkLinkStore;
        const threads = yield* WorkThreads.WorkThreads;
        const item = yield* createItem;
        yield* work.setLink(owner, { ref: item.ref, threadId: manual, action: "link" });
        yield* store.link({
          ...item.ref,
          threadId: factory,
          source: "started",
          origin: "factory",
          snapshot: {
            key: item.key,
            title: item.title,
            status: item.status,
            url: item.url,
            revision: item.revision,
            autoStarted: false,
          },
        });

        const first = yield* threads.start(starter, startInput(item.ref));
        assert.isFalse(first.resumed);
        assert.notInclude([manual, factory], first.threadId);
        assert.strictEqual(control.launched.length, 1);
        // A later start finds the thread the first one launched.
        assert.deepStrictEqual(yield* threads.start(starter, startInput(item.ref)), {
          threadId: first.threadId,
          resumed: true,
        });
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("removes the link when the launch fails", () =>
    Effect.gen(function* () {
      const { control, layer } = yield* setup();
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const links = yield* WorkLinkStore.WorkLinkStore;
        const item = yield* createItem;
        control.failNext = true;
        const exit = yield* Effect.exit(
          threads.start(starter, {
            ref: item.ref,
            creationSource: "web",
            mode: "implement",
            force: false,
          }),
        );
        assert.isTrue(Exit.isFailure(exit));
        assert.deepStrictEqual(yield* links.listByItem(item.ref.sourceId, item.ref.itemId), []);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("needs thread control as well as Work reads", () =>
    Effect.gen(function* () {
      const { control, layer } = yield* setup();
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const item = yield* createItem;
        const error = yield* Effect.flip(
          threads.start(owner, {
            ref: item.ref,
            creationSource: "web",
            mode: "implement",
            force: false,
          }),
        );
        assert.strictEqual(error._tag, "WorkPermissionDenied");
        assert.strictEqual(control.launched.length, 0);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("refuses a start nothing names a model for, and launches nothing", () =>
    Effect.gen(function* () {
      const { control, layer } = yield* setup({ noProjectModel: true });
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const item = yield* createItem;
        const start = {
          ref: item.ref,
          creationSource: "web",
          mode: "scope",
          force: false,
        } as const;
        const error = yield* Effect.flip(threads.start(starter, start));
        assert.strictEqual(error._tag, "WorkModelMissing");
        assert.strictEqual(toWorkError(error).reason, "model_missing");
        assert.strictEqual(control.launched.length, 0);

        yield* threads.start(starter, { ...start, modelSelection });
        assert.deepStrictEqual(control.launched[0]?.modelSelection, modelSelection);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("never launches on a provider the project turns off", () =>
    Effect.gen(function* () {
      const { control, layer } = yield* setup({ turnedOff: modelSelection.instanceId });
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const item = yield* createItem;
        const start = startInput(item.ref);
        const allowed = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" };

        const chosen = yield* Effect.flip(threads.start(starter, { ...start, modelSelection }));
        assert.strictEqual(chosen._tag, "WorkInvalid");
        // The project default names the provider turned off, so only an allowed fallback runs.
        const fallbackOff = yield* Effect.flip(
          threads.start(starter, { ...start, fallbackModelSelection: modelSelection }),
        );
        assert.strictEqual(fallbackOff._tag, "WorkModelMissing");
        assert.strictEqual(control.launched.length, 0);

        yield* threads.start(starter, { ...start, fallbackModelSelection: allowed });
        assert.deepStrictEqual(control.launched[0]?.modelSelection, allowed);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("treats equivalent spellings of one item as one item", () =>
    Effect.gen(function* () {
      const { control, layer } = yield* setup({ kind: "github" });
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        const source = yield* work.saveSource(owner, {
          projectId,
          label: "Issues",
          config: { kind: "github", host: "github.com", owner: "acme", name: "app" },
        });
        const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Fix" });
        assert.strictEqual(item.ref.itemId, "1");
        control.gate = yield* Deferred.make<void>();
        control.entered = yield* Deferred.make<void>();

        const padded = { sourceId: item.ref.sourceId, itemId: WorkItemId.make("01") };
        const first = yield* Effect.forkChild(threads.start(starter, startInput(padded)));
        yield* Deferred.await(control.entered);
        const second = yield* Effect.forkChild(threads.start(starter, startInput(item.ref)));
        yield* Deferred.succeed(control.gate, undefined);
        const [a, b] = [yield* Fiber.join(first), yield* Fiber.join(second)];

        assert.strictEqual(control.launched.length, 1);
        assert.deepStrictEqual(b, { threadId: a.threadId, resumed: true });
        // The link is stored under the canonical id, so either spelling finds it.
        assert.deepStrictEqual(
          (yield* links.listByThread(a.threadId)).map((link) => link.itemId),
          ["1"],
        );
        assert.strictEqual((yield* work.listLinks(owner, { ref: padded })).links.length, 1);

        // A spelling that only `Number` reads as 1 is not that issue, so it cannot start a
        // second thread for it.
        const exponent = { sourceId: item.ref.sourceId, itemId: WorkItemId.make("1e0") };
        const refused = yield* Effect.flip(threads.start(starter, startInput(exponent)));
        assert.strictEqual(refused._tag, "WorkItemNotFound");
        assert.strictEqual(control.launched.length, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("keeps one thread when a launch outlasts any grace period and the sweep runs", () =>
    Effect.gen(function* () {
      const { control, layer } = yield* setup();
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        const item = yield* createItem;
        control.gate = yield* Deferred.make<void>();
        control.entered = yield* Deferred.make<void>();

        const first = yield* Effect.forkChild(threads.start(starter, startInput(item.ref)));
        yield* Deferred.await(control.entered);
        const launching = control.launched[0]!.threadId!;
        // The launch is still running long after the old 60-second grace, and the link sweep
        // runs meanwhile: the reservation keeps the link.
        yield* TestClock.adjust("5 minutes");
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.isTrue(yield* work.isLaunching(launching));
        assert.deepStrictEqual(
          (yield* links.listByItem(item.ref.sourceId, item.ref.itemId)).map(
            (link) => link.threadId,
          ),
          [launching],
        );

        const second = yield* Effect.forkChild(threads.start(starter, startInput(item.ref)));
        yield* Deferred.succeed(control.gate, undefined);
        const [a, b] = [yield* Fiber.join(first), yield* Fiber.join(second)];
        assert.strictEqual(control.launched.length, 1);
        assert.deepStrictEqual(b, { threadId: a.threadId, resumed: true });
        assert.isFalse(yield* work.isLaunching(launching));
      }).pipe(Effect.scoped, Effect.provide(layer));
    }),
  );

  it.effect("removes the reservation when the launch dies or its caller goes away", () =>
    Effect.gen(function* () {
      const { control, layer } = yield* setup();
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        const item = yield* createItem;
        const linked = links
          .listByItem(item.ref.sourceId, item.ref.itemId)
          .pipe(Effect.map((rows) => rows.map((link) => link.threadId)));

        // A defect in the launch.
        control.dieNext = true;
        const died = yield* Effect.exit(threads.start(starter, startInput(item.ref)));
        assert.isTrue(Exit.isFailure(died));
        assert.deepStrictEqual(yield* linked, []);

        // The caller is interrupted while the launch runs.
        control.gate = yield* Deferred.make<void>();
        control.entered = yield* Deferred.make<void>();
        const pending = yield* Effect.forkChild(threads.start(starter, startInput(item.ref)));
        yield* Deferred.await(control.entered);
        const abandoned = control.launched[1]!.threadId!;
        assert.deepStrictEqual(yield* linked, [abandoned]);
        yield* Fiber.interrupt(pending);
        assert.deepStrictEqual(yield* linked, []);
        assert.isFalse(yield* work.isLaunching(abandoned));

        // A retry launches a real thread instead of resuming one that does not exist.
        control.gate = null;
        control.entered = null;
        const retried = yield* threads.start(starter, startInput(item.ref));
        assert.strictEqual(retried.resumed, false);
        assert.notStrictEqual(retried.threadId, abandoned);
        assert.strictEqual(control.launched.length, 3);
        assert.deepStrictEqual(yield* linked, [retried.threadId]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not reopen an item someone changed while its thread launched", () =>
    Effect.gen(function* () {
      const { control, layer } = yield* setup();
      yield* Effect.gen(function* () {
        const threads = yield* WorkThreads.WorkThreads;
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        const item = yield* createItem;
        control.gate = yield* Deferred.make<void>();
        control.entered = yield* Deferred.make<void>();

        const pending = yield* Effect.forkChild(threads.start(starter, startInput(item.ref)));
        yield* Deferred.await(control.entered);
        // Someone finishes the item during the launch.
        yield* work.setStatus(owner, { ref: item.ref, status: "done" });
        yield* Deferred.succeed(control.gate, undefined);
        const started = yield* Fiber.join(pending);

        assert.strictEqual((yield* work.getItem(owner, { ref: item.ref })).status, "done");
        const [link] = yield* links.listByThread(started.threadId);
        assert.isFalse(link?.snapshot.autoStarted);
      }).pipe(Effect.provide(layer));
    }),
  );
});

const gitLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fd-work-start-base-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(NodeCrypto.layer),
  Layer.provideMerge(NodeServices.layer),
);

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.flatMap(GitVcsDriver.GitVcsDriver, (driver) =>
    driver.execute({ operation: "test.git", cwd, args, timeoutMs: 10_000 }),
  ).pipe(Effect.map((result) => result.stdout.trim()));

const emptyCommit = (cwd: string, message: string) =>
  git(cwd, [
    "-c",
    "user.name=Ada Lovelace",
    "-c",
    "user.email=ada@example.com",
    "commit",
    "--no-verify",
    "--no-gpg-sign",
    "--allow-empty",
    "-m",
    message,
  ]);

/**
 * A remote whose `main` moved on after the project's checkout was cloned, and the checkout on a
 * feature branch of its own: where a delivery of an item starts there depends on the setting.
 */
const checkoutOnFeatureBranch = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-work-start-base-" });
  const remote = path.join(root, "remote.git");
  const host = path.join(root, "host");
  const checkout = path.join(root, "checkout");
  yield* git(root, ["init", "--bare", "-b", "main", remote]);
  yield* git(root, ["clone", "--quiet", remote, host]);
  yield* git(host, ["checkout", "-b", "main"]);
  yield* emptyCommit(host, "chore: root");
  yield* git(host, ["push", "--quiet", "origin", "main"]);
  yield* git(root, ["clone", "--quiet", remote, checkout]);
  yield* git(checkout, ["checkout", "--quiet", "--no-track", "-b", "feature/elsewhere"]);
  yield* emptyCommit(checkout, "feat: work in progress");
  yield* emptyCommit(host, "feat: merged on the host");
  yield* git(host, ["push", "--quiet", "origin", "main"]);
  return { checkout, merged: yield* git(host, ["rev-parse", "HEAD"]) };
});

/** Factory's branch settings as the server provides them to Work, over the same database. */
const factoryStartBase = Factory.layerWorkStartBase.pipe(
  Layer.provide(Factory.FactorySettings.layer),
  Layer.provide(Factory.layerPersistence),
  Layer.provide(gitLayer),
  Layer.orDie,
);

const checkoutSettings = Schema.decodeSync(FactoryProjectSettings)({
  branches: { topLevelStart: "checkout" },
});

/** Factory's branch settings for a project that starts new work from its checkout. */
const checkoutStartBase = Factory.layerWorkStartBase.pipe(
  Layer.provide(
    Layer.mock(Factory.FactorySettings.FactorySettings)({
      get: () => Effect.succeed(checkoutSettings),
    }),
  ),
  Layer.provide(gitLayer),
  Layer.orDie,
);

describe("WorkThreads.start with Factory's branch settings", () => {
  const start = (mode: "implement" | "plan" | "scope") =>
    Effect.gen(function* () {
      const threads = yield* WorkThreads.WorkThreads;
      const item = yield* createItem;
      return yield* threads.start(starter, {
        ref: item.ref,
        creationSource: "web",
        mode,
        workspaceStrategy: { type: "worktree" },
        force: true,
      });
    });

  const launchedBases = (control: LaunchControl) =>
    control.launched.map((launch) =>
      launch.workspaceStrategy?.type === "worktree" ? launch.workspaceStrategy.baseRef : null,
    );

  it.effect.each(["implement", "plan"] as const)(
    "starts a %s thread from the default branch a delivery starts from",
    (mode) =>
      Effect.gen(function* () {
        const { checkout, merged } = yield* checkoutOnFeatureBranch;
        const { control, layer } = yield* setup({
          workspaceRoot: checkout,
          startBase: factoryStartBase,
        });
        yield* start(mode).pipe(Effect.provide(layer));

        assert.deepStrictEqual(launchedBases(control), ["refs/remotes/origin/main"]);
        assert.strictEqual(yield* git(checkout, ["rev-parse", "refs/remotes/origin/main"]), merged);
      }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("starts a scope thread from HEAD as before", () =>
    Effect.gen(function* () {
      const { checkout } = yield* checkoutOnFeatureBranch;
      const { control, layer } = yield* setup({
        workspaceRoot: checkout,
        startBase: factoryStartBase,
      });
      yield* start("scope").pipe(Effect.provide(layer));
      assert.deepStrictEqual(launchedBases(control), ["HEAD"]);
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("starts from the checkout when the project's settings say so", () =>
    Effect.gen(function* () {
      const { checkout } = yield* checkoutOnFeatureBranch;
      const { control, layer } = yield* setup({
        workspaceRoot: checkout,
        startBase: checkoutStartBase,
      });
      yield* start("implement").pipe(Effect.provide(layer));
      // The checkout's branch tracks no remote branch, so the checkout rule answers HEAD.
      assert.deepStrictEqual(launchedBases(control), ["HEAD"]);
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("starts a child's implement thread on its parent's branch, made from main", () =>
    Effect.gen(function* () {
      const { checkout, merged } = yield* checkoutOnFeatureBranch;
      const { control, layer } = yield* setup({
        workspaceRoot: checkout,
        startBase: factoryStartBase,
      });
      const parent = yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const threads = yield* WorkThreads.WorkThreads;
        const source = yield* work.saveSource(owner, {
          projectId,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const epic = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Epic" });
        const child = yield* work.createItem(owner, {
          sourceId: source.sourceId,
          title: "Ticket",
          parent: epic.ref.itemId,
        });
        yield* threads.start(starter, {
          ref: child.ref,
          creationSource: "web",
          mode: "implement",
          workspaceStrategy: { type: "worktree" },
          force: true,
        });
        return epic;
      }).pipe(Effect.provide(layer));

      const branch = `release/${parent.ref.itemId}`;
      assert.deepStrictEqual(launchedBases(control), [`refs/remotes/origin/${branch}`]);
      assert.include(yield* git(checkout, ["ls-remote", "--heads", "origin", branch]), merged);
      assert.strictEqual(
        yield* git(checkout, ["config", `branch.${branch}.t3-merge-base`]),
        "main",
      );
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect(
    "refuses an implement start, naming the setting, when the default branch cannot be fetched",
    () =>
      Effect.gen(function* () {
        const { checkout } = yield* checkoutOnFeatureBranch;
        yield* git(checkout, ["remote", "set-url", "origin", "/nonexistent/remote.git"]);
        const { control, layer } = yield* setup({
          workspaceRoot: checkout,
          startBase: factoryStartBase,
        });
        const refused = yield* Effect.flip(start("implement").pipe(Effect.provide(layer)));
        assert.strictEqual(refused._tag, "WorkInvalid");
        assert.include(refused.message, '"Top-level items start from"');
        assert.strictEqual(control.launched.length, 0);
      }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );
});
