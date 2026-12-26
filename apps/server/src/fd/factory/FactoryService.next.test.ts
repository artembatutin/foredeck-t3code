import { assert, describe, it } from "@effect/vitest";
import {
  AuthSettingsWriteScope,
  AuthWorkReadScope,
  AuthWorkWriteScope,
} from "@t3tools/contracts/auth";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  FACTORY_AUTOPILOT_LABEL,
  FACTORY_NEEDS_OWNER_LABEL,
  type FactoryCommand,
  FactoryDeliveryId,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import {
  type WorkItemRef,
  workItemRefString,
  WorkItemId,
  type WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProjectService from "../../project/ProjectService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { type WorkActor, workBranchName, WorkService } from "../work-management/index.ts";
import * as FactoryService from "./FactoryService.ts";
import * as FactorySettings from "./FactorySettings.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import { queuedDeliveryState } from "./pipeline/state.ts";
import {
  drainFactory,
  git,
  stateOf,
  verifyCommands,
  type World,
  withProject,
} from "./testkit/deliveryHarness.ts";

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope, AuthSettingsWriteScope],
  label: "owner",
};

const identity = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];

const decodeSettings = Schema.decodeUnknownSync(FactoryProjectSettings);

/**
 * What the Work service the server runs with does differently in a test: pages of at most
 * `pageLimit` items, so a source spans several; one source's first or later pages read stale or
 * fail to read; and an effect run once just before Factory's start reads an item's reference,
 * as a start from somewhere else that takes the item first.
 */
interface WorkFaults {
  pageLimit: number;
  page?:
    | {
        readonly sourceId: WorkSourceId;
        readonly pages: "first" | "later";
        readonly fault: "stale" | "unreadable";
      }
    | undefined;
  beforeStart?: { readonly ref: WorkItemRef; readonly run: Effect.Effect<void> } | undefined;
}

const faulty =
  (faults: WorkFaults) =>
  (service: WorkService.WorkService["Service"]): WorkService.WorkService["Service"] => ({
    ...service,
    listItems: (actor, query) => {
      const limited = { ...query, limit: Math.min(query.limit, faults.pageLimit) };
      const { page } = faults;
      if (
        page === undefined ||
        page.sourceId !== query.sourceId ||
        (page.pages === "later") !== (query.cursor !== undefined)
      ) {
        return service.listItems(actor, limited);
      }
      return page.fault === "stale"
        ? service.listItems(actor, limited).pipe(Effect.map((read) => ({ ...read, stale: true })))
        : // The source refuses a cursor it never issued, as it would a page it cannot serve.
          service.listItems(actor, { ...limited, cursor: "unreadable" });
    },
    canonicalRef: (ref) =>
      Effect.suspend(() => {
        const hook = faults.beforeStart;
        if (hook === undefined || workItemRefString(hook.ref) !== workItemRefString(ref)) {
          return Effect.void;
        }
        faults.beforeStart = undefined;
        return hook.run;
      }).pipe(Effect.andThen(service.canonicalRef(ref))),
  });

interface Task {
  readonly id: string;
  readonly title: string;
  readonly status: "todo" | "in_progress" | "ready" | "done";
  /** Sources list newest first, so the day decides the order; all sort before the harness item. */
  readonly day: number;
  readonly labels?: string;
  readonly blockedBy?: string;
  readonly priority?: "high" | "medium" | "low";
  /** The day of January 2000 it was created, so before the harness's item; none by default. */
  readonly created?: number;
  /** The file's name when it is not the id's. */
  readonly file?: string;
  readonly body?: string;
  /** The id of the item it sits under. */
  readonly parent?: string;
}

/** Writes task files into a Markdown source's directory, commits them and drops Work's caches. */
const writeTasks = (world: World, directory: string, tasks: ReadonlyArray<Task>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const task of tasks) {
      const text = [
        "---",
        `id: ${task.id}`,
        `title: ${task.title}`,
        `status: ${task.status}`,
        ...(task.labels === undefined ? [] : [`labels: ${task.labels}`]),
        ...(task.blockedBy === undefined ? [] : [`blocked_by: ${task.blockedBy}`]),
        ...(task.parent === undefined ? [] : [`parent: ${task.parent}`]),
        ...(task.priority === undefined ? [] : [`priority: ${task.priority}`]),
        ...(task.created === undefined
          ? []
          : [`created: 2000-01-${String(task.created).padStart(2, "0")}T00:00:00.000Z`]),
        `updated: 2099-01-${String(task.day).padStart(2, "0")}T00:00:00.000Z`,
        "---",
        "",
        ...(task.body === undefined ? [] : [task.body, ""]),
      ].join("\n");
      yield* fileSystem.writeFileString(
        path.join(world.root, directory, `${task.file ?? task.id}.md`),
        text,
      );
    }
    // A plain folder of several repositories has nothing to commit them in.
    if (yield* fileSystem.exists(path.join(world.root, ".git"))) {
      yield* git(world.root, ["add", "-A"]);
      yield* git(world.root, [...identity, "commit", "--no-verify", "-m", "docs: add tasks"]);
    }
    const work = yield* WorkService.WorkService;
    yield* work.refresh(owner, {});
  }).pipe(Effect.orDie);

const refOf = (sourceId: WorkSourceId, itemId: string): WorkItemRef => ({
  sourceId,
  itemId: WorkItemId.make(itemId),
});

/**
 * The project's two Markdown sources in the order added, listed two to a page. tasks: `blocked`
 * (blocked by `inProgress`, labelled auto), `linked` (to an idle thread), `inProgress`, the
 * harness's item. backlog: `later` (labelled later), `auto`, `autoToo` (labelled auto). Only
 * backlog's three and the harness's item are Ready.
 */
const seed = (world: World) =>
  Effect.gen(function* () {
    const work = yield* WorkService.WorkService;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tasks = world.itemRef.sourceId;
    const backlog = (yield* work.saveSource(owner, {
      projectId: world.projectId,
      label: "Backlog",
      config: { kind: "markdown", directory: "backlog", autoStart: false },
    })).sourceId;
    yield* writeTasks(world, "tasks", [
      {
        id: "fd-b00001",
        title: "Blocked",
        status: "todo",
        day: 6,
        labels: "auto",
        blockedBy: "fd-b00002",
      },
      { id: "fd-b00002", title: "In progress", status: "in_progress", day: 3 },
      { id: "fd-b00003", title: "Linked", status: "todo", day: 4 },
    ]);
    yield* writeTasks(world, "backlog", [
      { id: "fd-c00001", title: "Later", status: "todo", day: 3, labels: "later" },
      { id: "fd-c00002", title: "Auto", status: "todo", day: 2, labels: "auto" },
      { id: "fd-c00003", title: "Auto too", status: "todo", day: 1, labels: "auto" },
    ]);
    const refs = {
      blocked: refOf(tasks, "fd-b00001"),
      inProgress: refOf(tasks, "fd-b00002"),
      linked: refOf(tasks, "fd-b00003"),
      later: refOf(backlog, "fd-c00001"),
      auto: refOf(backlog, "fd-c00002"),
      autoToo: refOf(backlog, "fd-c00003"),
    };
    // An owner's thread whose run has ended: idle, and still open. Its project is a folder beside
    // the harness's, which goes with it.
    const elsewhere = path.join(path.dirname(world.root), "elsewhere");
    yield* fileSystem.makeDirectory(elsewhere).pipe(Effect.orDie);
    const idle = yield* world.ownerThreadAt(elsewhere, "Look into the linked task.");
    assert.strictEqual(yield* world.endRun(idle.runId, "completed"), "completed");
    yield* work
      .setLink(owner, { ref: refs.linked, threadId: idle.threadId, action: "link" })
      .pipe(Effect.orDie);
    return { tasks, backlog, refs, idleThread: idle.threadId };
  });

const startNext = (input: {
  readonly projectId: ProjectId;
  readonly label?: string;
  readonly runtimeModeCeiling?: RuntimeMode;
}) => Effect.flatMap(FactoryService.FactoryService, (service) => service.startNext(input));

/** The started delivery, failing the test when nothing started. */
const started = (result: FactoryService.FactoryStartNextResult) => {
  if (result.type !== "started") return assert.fail(`Nothing started: ${JSON.stringify(result)}`);
  return result.delivery;
};

/** Every delivery of the project, as `item status` lines, oldest first. */
const deliveredItems = (world: World) =>
  Effect.flatMap(FactoryService.FactoryService, (service) =>
    service.list({ projectId: world.projectId }),
  ).pipe(
    Effect.orDie,
    Effect.map((deliveries) =>
      deliveries.map(({ itemRef }) => workItemRefString(itemRef)).toReversed(),
    ),
  );

const key = workItemRefString;

describe("FactoryService.startNext picks", () => {
  it.live("starts a GitHub item once its retained dependency has closed", () => {
    let blockerOpen = true;
    const issue = () => ({
      id: "I_6",
      number: 6,
      title: "Add the export button",
      state: "OPEN",
      stateReason: null,
      url: "https://github.com/acme/alpha/issues/6",
      updatedAt: "2026-10-20T10:00:00Z",
      issueDependenciesSummary: { blockedBy: blockerOpen ? 1 : 0, totalBlockedBy: 1 },
      blockedBy: { nodes: [{ number: 2, state: blockerOpen ? "OPEN" : "CLOSED" }] },
      body: "Add the export button.",
      comments: { totalCount: 0, nodes: [] },
    });
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const work = yield* WorkService.WorkService;
          // Keep this pick on the GitHub source, rather than the harness's Markdown item.
          yield* work.disconnectSource(owner, { sourceId: world.itemRef.sourceId });
          const source = yield* work.saveSource(owner, {
            projectId: world.projectId,
            label: "GitHub",
            config: { kind: "github", host: "github.com", owner: "acme", name: "alpha" },
          });
          assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
            type: "nothing_ready",
            incomplete: false,
          });
          assert.deepStrictEqual(world.provider.started, []);

          blockerOpen = false;
          yield* work.refresh(owner, { sourceId: source.sourceId });
          const next = started(yield* startNext({ projectId: world.projectId }));
          assert.strictEqual(key(next.itemRef), key(refOf(source.sourceId, "6")));
          yield* world.launched(next.deliveryId);
          assert.deepStrictEqual(yield* deliveredItems(world), [key(next.itemRef)]);
        }),
      {
        githubApi: {
          graphql: (input) =>
            Effect.succeed(
              JSON.stringify({
                data: {
                  repository:
                    input.operation === "work.issues.list"
                      ? {
                          issues: {
                            pageInfo: { hasNextPage: false, endCursor: null },
                            nodes: [issue()],
                          },
                        }
                      : { issue: issue() },
                },
              }),
            ),
          rest: () =>
            Effect.succeed({
              status: 200,
              headers: {},
              body: JSON.stringify({ full_name: "acme/alpha", has_issues: true, id: 1 }),
              truncated: false,
              invalidUtf8: false,
            }),
        },
      },
    );
  });

  it.live("starts the first Ready item in Work's order across sources and pages", () => {
    const faults: WorkFaults = { pageLimit: 2 };
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { refs } = yield* seed(world);
          const work = yield* WorkService.WorkService;
          // The harness's item, last in tasks, has a delivery but no linked thread any more.
          const harness = yield* world.start;
          yield* work
            .setLink(owner, { ref: world.itemRef, threadId: harness.threadId, action: "unlink" })
            .pipe(Effect.orDie);

          // With a label only labelled items count: blocked is labelled but blocked, and later
          // comes first in backlog but is not labelled.
          const auto = started(yield* startNext({ projectId: world.projectId, label: "auto" }));
          assert.strictEqual(key(auto.itemRef), key(refs.auto));
          yield* world.launched(auto.deliveryId);

          // Without one, every page of tasks holds nothing Ready, so backlog's first item starts,
          // under the ceiling given.
          const first = started(
            yield* startNext({
              projectId: world.projectId,
              runtimeModeCeiling: "auto-accept-edits",
            }),
          );
          assert.strictEqual(key(first.itemRef), key(refs.later));
          assert.strictEqual(first.state.runtimeModeCeiling, "auto-accept-edits");
          assert.strictEqual(first.state.kind, "single");
          assert.strictEqual(first.state.status, "running");
          const author = yield* world.launched(first.deliveryId);
          const turn = world.provider.started.find(({ runId }) => runId === author.runId);
          assert.strictEqual(turn?.runtimePolicy.runtimeMode, "auto-accept-edits");

          // The next labelled item is on backlog's second page.
          const autoToo = started(yield* startNext({ projectId: world.projectId, label: "auto" }));
          assert.strictEqual(key(autoToo.itemRef), key(refs.autoToo));
          yield* world.launched(autoToo.deliveryId);

          // Each item started has an active delivery and an open thread now.
          assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
            type: "nothing_ready",
            incomplete: false,
          });
          assert.deepStrictEqual(yield* deliveredItems(world), [
            key(world.itemRef),
            key(refs.auto),
            key(refs.later),
            key(refs.autoToo),
          ]);
        }),
      { work: faulty(faults) },
    );
  });

  it.live("skips an item whose result waits on its owner until they dismiss it or deliver it", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const factory = yield* FactoryService.FactoryService;
        yield* writeTasks(world, "tasks", [
          { id: "fd-h00001", title: "Held too", status: "todo", day: 9 },
        ]);
        const other = refOf(world.itemRef.sourceId, "fd-h00001");
        // A thread of each item ended and settled: to do, unblocked, no open thread, no delivery.
        const ended = (ref: WorkItemRef) =>
          work
            .holdThreadResult({
              ref,
              threadId: ThreadId.make("thread-settled"),
              runStatus: "completed",
              at: "2026-11-28T10:00:00.000Z",
            })
            .pipe(Effect.orDie);
        const held = (ref: WorkItemRef) =>
          work.getItem(owner, { ref }).pipe(
            Effect.map((item) => item.held?.outcome),
            Effect.orDie,
          );
        yield* ended(world.itemRef);
        yield* ended(other);
        const nothing = { type: "nothing_ready", incomplete: false } as const;
        assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), nothing);

        // Dismissed, the item is Ready again and the next scheduled delivery takes it.
        yield* work.dismissResult(owner, { ref: other }).pipe(Effect.orDie);
        const next = started(yield* startNext({ projectId: world.projectId }));
        assert.strictEqual(key(next.itemRef), key(other));
        yield* world.launched(next.deliveryId);
        assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), nothing);

        // A start that names the held item is its owner's answer: it runs and the hold goes.
        assert.strictEqual(yield* held(world.itemRef), "finished");
        const named = yield* factory.start({ itemRef: world.itemRef }).pipe(Effect.orDie);
        yield* world.launched(named.deliveryId);
        assert.isUndefined(yield* held(world.itemRef));
      }),
    ),
  );

  it.live("skips an autopilot item that needs its owner, until they remove the label", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const factory = yield* FactoryService.FactoryService;
        yield* writeTasks(world, "tasks", [
          {
            id: "fd-h00002",
            title: "Owner decides",
            status: "todo",
            day: 9,
            labels: `${FACTORY_AUTOPILOT_LABEL}, ${FACTORY_NEEDS_OWNER_LABEL}`,
          },
        ]);
        const waiting = refOf(world.itemRef.sourceId, "fd-h00002");
        const input = { projectId: world.projectId, label: FACTORY_AUTOPILOT_LABEL };
        assert.deepStrictEqual(yield* startNext(input), {
          type: "nothing_ready",
          incomplete: false,
        });
        const listed = yield* factory.queue({ ...input, limit: 10 }).pipe(Effect.orDie);
        assert.deepStrictEqual(listed.queue, []);
        assert.deepStrictEqual(
          listed.notStarting.map(({ item, reason }) => ({ item: key(item.ref), reason })),
          [{ item: key(waiting), reason: "needs_owner" }],
        );
        assert.deepStrictEqual(yield* deliveredItems(world), []);

        yield* work
          .updateItem(owner, {
            ref: waiting,
            labels: { add: [], remove: [FACTORY_NEEDS_OWNER_LABEL] },
          })
          .pipe(Effect.orDie);
        const next = started(yield* startNext(input));
        assert.strictEqual(key(next.itemRef), key(waiting));
        yield* world.launched(next.deliveryId);
      }),
    ),
  );

  it.live("queues only the items in a source's pickup status, once one is named", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const factory = yield* FactoryService.FactoryService;
        const config = {
          kind: "markdown" as const,
          directory: "flow",
          autoStart: false,
          statuses: [
            { id: "todo", name: "To do", status: "todo" as const },
            { id: "ready", name: "Ready", status: "todo" as const },
            { id: "in_progress", name: "In progress", status: "in_progress" as const },
            { id: "done", name: "Done", status: "done" as const },
            { id: "cancelled", name: "Cancelled", status: "cancelled" as const },
          ],
        };
        const flow = yield* work.saveSource(owner, {
          projectId: world.projectId,
          label: "Flow",
          config: { ...config, pickupStatus: "ready" },
        });
        yield* writeTasks(world, "flow", [
          {
            id: "fd-p00001",
            title: "Ready",
            status: "ready",
            day: 2,
            labels: FACTORY_AUTOPILOT_LABEL,
          },
          {
            id: "fd-p00002",
            title: "Triage",
            status: "todo",
            day: 3,
            labels: FACTORY_AUTOPILOT_LABEL,
          },
        ]);
        yield* work.refresh(owner, { sourceId: flow.sourceId });
        const input = { projectId: world.projectId, label: FACTORY_AUTOPILOT_LABEL };
        const queued = yield* factory.queue({ ...input, limit: 10 }).pipe(Effect.orDie);
        assert.deepStrictEqual(
          queued.queue.map((item) => key(item.ref)),
          [key(refOf(flow.sourceId, "fd-p00001"))],
        );
        // Work marks the item Factory leaves out, so every client says it is not queued.
        const listed = yield* work
          .listItems(owner, { sourceId: flow.sourceId, limit: 10 })
          .pipe(Effect.orDie);
        assert.deepStrictEqual(
          listed.items
            .map((item) => [String(item.ref.itemId), item.outsidePickup === true] as const)
            .toSorted(),
          [
            ["fd-p00001", false],
            ["fd-p00002", true],
          ],
        );

        // Cleared, every to-do status queues again.
        const cleared = yield* work.saveSource(owner, {
          sourceId: flow.sourceId,
          projectId: world.projectId,
          label: "Flow",
          config: { ...config, pickupStatus: null },
          expectedVersion: flow.version,
        });
        yield* work.refresh(owner, { sourceId: cleared.sourceId });
        const all = yield* factory.queue({ ...input, limit: 10 }).pipe(Effect.orDie);
        assert.deepStrictEqual(
          all.queue.map((item) => key(item.ref)).toSorted(),
          [
            key(refOf(flow.sourceId, "fd-p00001")),
            key(refOf(flow.sourceId, "fd-p00002")),
          ].toSorted(),
        );
      }),
    ),
  );

  it.live("skips an item while a thread launch for it is in flight", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const linked = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        // A launch links its thread before the thread exists, and holds it while it runs.
        const launching = yield* work
          .linkLaunch(
            { ref: world.itemRef, threadId: ThreadId.make("thread-launching"), origin: "factory" },
            Deferred.succeed(linked, undefined).pipe(Effect.andThen(Deferred.await(release))),
          )
          .pipe(Effect.orDie, Effect.forkChild);
        yield* Deferred.await(linked);

        assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
          type: "nothing_ready",
          incomplete: false,
        });

        // Once the launch is over, a link whose thread never came is no open thread.
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(launching);
        const next = started(yield* startNext({ projectId: world.projectId }));
        assert.strictEqual(key(next.itemRef), key(world.itemRef));
        yield* world.launched(next.deliveryId);
      }),
    ),
  );

  it.live("finds nothing Ready in an empty project, and refuses one it cannot deliver from", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const projects = yield* ProjectService.ProjectService;
        const work = yield* WorkService.WorkService;
        const settings = yield* FactorySettings.FactorySettings;
        const projectId = ProjectId.make("project-empty");
        const root = path.join(path.dirname(world.root), "empty");
        yield* fileSystem.makeDirectory(root).pipe(Effect.orDie);
        yield* projects
          .create({
            commandId: CommandId.make("create-empty-project"),
            projectId,
            title: "Empty",
            workspaceRoot: root,
          })
          .pipe(Effect.orDie);
        yield* work
          .saveSource(owner, {
            projectId,
            label: "Tasks",
            config: { kind: "markdown", directory: "tasks", autoStart: false },
          })
          .pipe(Effect.orDie);

        // Without a verify command no start could go through, Ready or not.
        const unconfigured = yield* Effect.flip(startNext({ projectId }));
        assert.strictEqual(unconfigured._tag, "FactoryVerifyCommandMissingError");
        yield* settings
          .set(projectId, decodeSettings({ verifyCommand: verifyCommands.passes }))
          .pipe(Effect.orDie);
        // Nor without a model for the author: nothing stands in for one nobody chose.
        const modelless = yield* Effect.flip(startNext({ projectId }));
        assert.strictEqual(modelless._tag, "FactoryModelMissingError");
        // Nor on a model whose provider the project turns off.
        const serverSettings = yield* ServerSettings.ServerSettingsService;
        yield* serverSettings
          .updateSettings({
            projectSettingsOverrides: {
              [projectId]: {
                providerInstances: { [ProviderInstanceId.make("off")]: { enabled: false } },
              },
            },
          })
          .pipe(Effect.orDie);
        yield* settings
          .set(
            projectId,
            decodeSettings({
              verifyCommand: verifyCommands.passes,
              roles: { author: { instanceId: "off", model: "test-model" } },
            }),
          )
          .pipe(Effect.orDie);
        const turnedOff = yield* Effect.flip(startNext({ projectId }));
        assert.strictEqual(
          turnedOff._tag === "FactoryModelMissingError" ? turnedOff.turnedOff : turnedOff._tag,
          ProviderInstanceId.make("off"),
        );
        yield* settings
          .set(
            projectId,
            decodeSettings({
              verifyCommand: verifyCommands.passes,
              roles: { author: { instanceId: "codex", model: "test-model" } },
            }),
          )
          .pipe(Effect.orDie);

        assert.deepStrictEqual(yield* startNext({ projectId }), {
          type: "nothing_ready",
          incomplete: false,
        });
        const gone = yield* Effect.flip(startNext({ projectId: ProjectId.make("project-gone") }));
        assert.strictEqual(gone._tag, "FactoryProjectMissingError");
        // The harness's project, with its one Ready item, was never touched.
        assert.deepStrictEqual(yield* deliveredItems(world), []);
      }),
    ),
  );
});

/** Starts the project's next pick and launches it, answering its item's key. */
const pickNext = (world: World) =>
  Effect.gen(function* () {
    const delivery = started(yield* startNext({ projectId: world.projectId }));
    yield* world.launched(delivery.deliveryId);
    return key(delivery.itemRef);
  });

describe("FactoryService.startNext order", () => {
  it.live("starts the oldest Ready item first, though the source lists the newest first", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const tasks = world.itemRef.sourceId;
        yield* writeTasks(world, "tasks", [
          { id: "fd-n00001", title: "Newest", status: "todo", day: 3, created: 3 },
          { id: "fd-n00002", title: "Middle", status: "todo", day: 2, created: 2 },
          { id: "fd-n00003", title: "Oldest", status: "todo", day: 1, created: 1 },
        ]);
        const work = yield* WorkService.WorkService;
        const listed = yield* work
          .listItems(owner, { sourceId: tasks, limit: 10 })
          .pipe(Effect.orDie);
        assert.deepStrictEqual(
          listed.items.map(({ ref }) => ref.itemId),
          ["fd-n00001", "fd-n00002", "fd-n00003", world.itemRef.itemId],
        );

        // The harness's item was created now, after all three.
        assert.deepStrictEqual(
          [
            yield* pickNext(world),
            yield* pickNext(world),
            yield* pickNext(world),
            yield* pickNext(world),
          ],
          [
            key(refOf(tasks, "fd-n00003")),
            key(refOf(tasks, "fd-n00002")),
            key(refOf(tasks, "fd-n00001")),
            key(world.itemRef),
          ],
        );
      }),
    ),
  );

  it.live("starts the highest priority first, whatever its age, and no priority last", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const tasks = world.itemRef.sourceId;
        yield* writeTasks(world, "tasks", [
          { id: "fd-p00001", title: "None", status: "todo", day: 4, created: 1 },
          { id: "fd-p00002", title: "Low", status: "todo", day: 3, created: 2, priority: "low" },
          {
            id: "fd-p00003",
            title: "Medium",
            status: "todo",
            day: 2,
            created: 3,
            priority: "medium",
          },
          { id: "fd-p00004", title: "High", status: "todo", day: 1, created: 4, priority: "high" },
        ]);
        const picks: Array<string> = [];
        for (let call = 0; call < 5; call++) picks.push(yield* pickNext(world));
        assert.deepStrictEqual(picks, [
          key(refOf(tasks, "fd-p00004")),
          key(refOf(tasks, "fd-p00003")),
          key(refOf(tasks, "fd-p00002")),
          key(refOf(tasks, "fd-p00001")),
          key(world.itemRef),
        ]);
      }),
    ),
  );

  it.live("starts a low item a queued high item waits on before an older medium item", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const tasks = world.itemRef.sourceId;
        yield* writeTasks(world, "tasks", [
          {
            id: "fd-w00001",
            title: "Medium",
            status: "todo",
            day: 3,
            created: 1,
            priority: "medium",
          },
          { id: "fd-w00002", title: "Low", status: "todo", day: 2, created: 2, priority: "low" },
          {
            id: "fd-w00003",
            title: "High",
            status: "todo",
            day: 1,
            created: 3,
            priority: "high",
            blockedBy: "fd-w00002",
          },
        ]);
        assert.strictEqual(yield* pickNext(world), key(refOf(tasks, "fd-w00002")));
        assert.strictEqual(yield* pickNext(world), key(refOf(tasks, "fd-w00001")));
      }),
    ),
  );

  it.live(
    "skips a better item that is blocked, held, delivering or has an open thread for the next",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const work = yield* WorkService.WorkService;
          const factory = yield* FactoryService.FactoryService;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tasks = world.itemRef.sourceId;
          const high = { status: "todo", priority: "high" } as const;
          yield* writeTasks(world, "tasks", [
            { id: "fd-s00001", title: "Blocker", status: "in_progress", day: 9 },
            {
              ...high,
              id: "fd-s00002",
              title: "Blocked",
              day: 8,
              created: 1,
              blockedBy: "fd-s00001",
            },
            { ...high, id: "fd-s00003", title: "Held", day: 7, created: 2 },
            { ...high, id: "fd-s00004", title: "Delivering", day: 6, created: 3 },
            { ...high, id: "fd-s00005", title: "Linked", day: 5, created: 4 },
            {
              id: "fd-s00006",
              title: "Medium",
              status: "todo",
              day: 3,
              created: 9,
              priority: "medium",
            },
            // Older and listed first, but with no priority.
            { id: "fd-s00007", title: "None", status: "todo", day: 4, created: 1 },
          ]);
          yield* work
            .holdThreadResult({
              ref: refOf(tasks, "fd-s00003"),
              threadId: ThreadId.make("thread-settled"),
              runStatus: "completed",
              at: "2026-11-28T10:00:00.000Z",
            })
            .pipe(Effect.orDie);
          const delivering = yield* factory
            .start({ itemRef: refOf(tasks, "fd-s00004") })
            .pipe(Effect.orDie);
          yield* world.launched(delivering.deliveryId);
          // Its thread is unlinked, so only the active delivery keeps it from a second one.
          yield* work
            .setLink(owner, {
              ref: refOf(tasks, "fd-s00004"),
              threadId: (yield* stateOf(delivering.deliveryId)).threads.author!,
              action: "unlink",
            })
            .pipe(Effect.orDie);
          const elsewhere = path.join(path.dirname(world.root), "elsewhere");
          yield* fileSystem.makeDirectory(elsewhere).pipe(Effect.orDie);
          const idle = yield* world.ownerThreadAt(elsewhere, "Look into the linked task.");
          assert.strictEqual(yield* world.endRun(idle.runId, "completed"), "completed");
          yield* work
            .setLink(owner, {
              ref: refOf(tasks, "fd-s00005"),
              threadId: idle.threadId,
              action: "link",
            })
            .pipe(Effect.orDie);

          assert.strictEqual(yield* pickNext(world), key(refOf(tasks, "fd-s00006")));
        }),
      ),
  );

  it.live("starts the next oldest when an older item is blocked or held", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const tasks = world.itemRef.sourceId;
        yield* writeTasks(world, "tasks", [
          { id: "fd-k00001", title: "Blocker", status: "in_progress", day: 9 },
          { id: "fd-k00002", title: "Newest", status: "todo", day: 8, created: 4 },
          { id: "fd-k00003", title: "Next oldest", status: "todo", day: 7, created: 3 },
          { id: "fd-k00004", title: "Held", status: "todo", day: 6, created: 2 },
          {
            id: "fd-k00005",
            title: "Blocked",
            status: "todo",
            day: 5,
            created: 1,
            blockedBy: "fd-k00001",
          },
        ]);
        yield* work
          .holdThreadResult({
            ref: refOf(tasks, "fd-k00004"),
            threadId: ThreadId.make("thread-settled"),
            runStatus: "completed",
            at: "2026-11-28T10:00:00.000Z",
          })
          .pipe(Effect.orDie);
        assert.deepStrictEqual(
          [yield* pickNext(world), yield* pickNext(world)],
          [key(refOf(tasks, "fd-k00003")), key(refOf(tasks, "fd-k00002"))],
        );
      }),
    ),
  );

  it.live("starts items created at the same time in id order, whatever the source's order", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const tasks = world.itemRef.sourceId;
        const equal = { status: "todo", priority: "medium", created: 1 } as const;
        yield* writeTasks(world, "tasks", [
          { id: "fd-q00003", title: "No priority", status: "todo", day: 4, created: 1 },
          // Listed by update time, so the later ids come first.
          { ...equal, id: "fd-q00002", title: "Second id", day: 3 },
          { ...equal, id: "fd-q00001", title: "First id", day: 2 },
          { id: "fd-q00004", title: "Fourth id", status: "todo", day: 5, created: 1 },
        ]);
        assert.deepStrictEqual(
          [
            yield* pickNext(world),
            yield* pickNext(world),
            yield* pickNext(world),
            yield* pickNext(world),
          ],
          [
            key(refOf(tasks, "fd-q00001")),
            key(refOf(tasks, "fd-q00002")),
            key(refOf(tasks, "fd-q00003")),
            key(refOf(tasks, "fd-q00004")),
          ],
        );
      }),
    ),
  );

  it.live("picks the best Ready item across every page of every source", () => {
    const faults: WorkFaults = { pageLimit: 2 };
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const work = yield* WorkService.WorkService;
          const tasks = world.itemRef.sourceId;
          const backlog = (yield* work
            .saveSource(owner, {
              projectId: world.projectId,
              label: "Backlog",
              config: { kind: "markdown", directory: "backlog", autoStart: false },
            })
            .pipe(Effect.orDie)).sourceId;
          // Two pages each: tasks lists the harness's item and its medium one second.
          yield* writeTasks(world, "tasks", [
            { id: "fd-t00001", title: "First", status: "todo", day: 5, created: 1 },
            { id: "fd-t00002", title: "Second", status: "todo", day: 4, created: 1 },
            {
              id: "fd-t00003",
              title: "Medium",
              status: "todo",
              day: 3,
              created: 5,
              priority: "medium",
            },
          ]);
          yield* writeTasks(world, "backlog", [
            { id: "fd-v00001", title: "Low", status: "todo", day: 3, created: 3, priority: "low" },
            {
              id: "fd-v00002",
              title: "Older low",
              status: "todo",
              day: 2,
              created: 2,
              priority: "low",
            },
            {
              id: "fd-v00003",
              title: "High",
              status: "todo",
              day: 1,
              created: 9,
              priority: "high",
            },
          ]);
          assert.deepStrictEqual(
            [yield* pickNext(world), yield* pickNext(world), yield* pickNext(world)],
            [
              key(refOf(backlog, "fd-v00003")),
              key(refOf(tasks, "fd-t00003")),
              key(refOf(backlog, "fd-v00002")),
            ],
          );
        }),
      { work: faulty(faults) },
    );
  });

  it.live("starts nothing from a source longer than it reads", () => {
    const faults: WorkFaults = { pageLimit: 1 };
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          // One item a page: with the harness's item, one page past the bound.
          const many = Array.from({ length: FactoryService.NEXT_PAGES_PER_SOURCE }, (_, index) => ({
            id: `fd-w${String(index).padStart(5, "0")}`,
            title: `Item ${index}`,
            status: "todo" as const,
            day: 1 + (index % 28),
          }));
          yield* writeTasks(world, "tasks", many);
          assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
            type: "nothing_ready",
            incomplete: true,
            holding: { sourceId: world.itemRef.sourceId, source: "Tasks" },
          });

          // Two a page, it is read whole.
          faults.pageLimit = 2;
          assert.strictEqual(yield* pickNext(world), key(world.itemRef));
        }),
      { work: faulty(faults) },
    );
  });
});

describe("FactoryService.startNext over a listing it cannot read whole", () => {
  it.live.each(["stale", "unreadable"] as const)(
    "starts nothing over a %s later page, a Ready item on the page before it included",
    (fault) => {
      const faults: WorkFaults = { pageLimit: 2 };
      return withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const { tasks, refs, idleThread } = yield* seed(world);
            const work = yield* WorkService.WorkService;
            // Tasks' second page holds the harness's item, Ready; backlog's items are Ready too.
            faults.page = { sourceId: tasks, pages: "later", fault };

            assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
              type: "nothing_ready",
              incomplete: true,
              holding: { sourceId: tasks, source: "Tasks" },
            });
            assert.deepStrictEqual(yield* deliveredItems(world), []);

            // An item on the page read before it is Ready once its thread is unlinked, but the
            // unread page may hold a better pick.
            yield* work
              .setLink(owner, { ref: refs.linked, threadId: idleThread, action: "unlink" })
              .pipe(Effect.orDie);
            assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
              type: "nothing_ready",
              incomplete: true,
              holding: { sourceId: tasks, source: "Tasks" },
            });
            assert.deepStrictEqual(yield* deliveredItems(world), []);

            // Read whole, the pick is the harness's item, the one Ready item with a creation time.
            faults.page = undefined;
            const next = started(yield* startNext({ projectId: world.projectId }));
            assert.strictEqual(key(next.itemRef), key(world.itemRef));
            yield* world.launched(next.deliveryId);
          }),
        { work: faulty(faults) },
      );
    },
  );

  it.live("takes a stale first page as unread, Ready items on it included", () => {
    const faults: WorkFaults = { pageLimit: 2 };
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { backlog } = yield* seed(world);
          // Backlog's first page lists its first two items, both Ready, but the listing misses
          // items it could not index, which may come first.
          faults.page = { sourceId: backlog, pages: "first", fault: "stale" };
          assert.deepStrictEqual(yield* startNext({ projectId: world.projectId, label: "later" }), {
            type: "nothing_ready",
            incomplete: true,
            holding: { sourceId: backlog, source: "Backlog" },
          });
          assert.deepStrictEqual(yield* deliveredItems(world), []);
        }),
      { work: faulty(faults) },
    );
  });

  it.live("starts nothing past a task file Work cannot read, labelled or not", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const work = yield* WorkService.WorkService;
        const tasks = world.itemRef.sourceId;
        // The harness's item has a delivery, so the first source holds nothing Ready but this.
        yield* world.start;
        // A task file Work lists but never reads: a symbolic link, of unknown status and labels,
        // which a status or label filter would leave out.
        const unread = path.join(world.root, "tasks", "fd-g00001.md");
        yield* fileSystem.symlink(path.join(world.root, "README.md"), unread).pipe(Effect.orDie);
        yield* work.refresh(owner, {}).pipe(Effect.orDie);
        const listed = yield* work
          .listItems(owner, { sourceId: tasks, limit: 100 })
          .pipe(Effect.orDie);
        assert.deepStrictEqual(
          listed.items.map(({ ref, status, invalid }) => [ref.itemId, status, invalid?.code]),
          [
            [world.itemRef.itemId, "todo", undefined],
            ["fd-g00001", "unknown", "symlink"],
          ],
        );
        const todo = yield* work
          .listItems(owner, { sourceId: tasks, statuses: ["todo"], limit: 100 })
          .pipe(Effect.orDie);
        assert.lengthOf(todo.items, 1);

        // Nothing comes after it, and it may be the one Ready item. Only its name is sent.
        const holding = {
          sourceId: tasks,
          source: "Tasks",
          item: {
            ref: refOf(tasks, "fd-g00001"),
            key: "fd-g00001",
            files: ["fd-g00001.md"],
            problem: "symlink",
          },
        };
        assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
          type: "nothing_ready",
          incomplete: true,
          holding,
        });
        // A Ready item of a later source comes after it, with its label or without one.
        const backlog = yield* work
          .saveSource(owner, {
            projectId: world.projectId,
            label: "Backlog",
            config: { kind: "markdown", directory: "backlog", autoStart: false },
          })
          .pipe(Effect.orDie);
        yield* writeTasks(world, "backlog", [
          { id: "fd-c00001", title: "Later", status: "todo", day: 1, labels: "later" },
        ]);
        for (const label of [undefined, "later"]) {
          assert.deepStrictEqual(
            yield* startNext({
              projectId: world.projectId,
              ...(label === undefined ? {} : { label }),
            }),
            { type: "nothing_ready", incomplete: true, holding },
          );
        }
        assert.deepStrictEqual(yield* deliveredItems(world), [key(world.itemRef)]);

        // Once the file is gone, the first source is read whole and the later item starts.
        yield* fileSystem.remove(unread).pipe(Effect.orDie);
        yield* git(world.root, ["add", "-A"]);
        yield* git(world.root, [...identity, "commit", "--no-verify", "-m", "docs: drop a link"]);
        yield* work.refresh(owner, {}).pipe(Effect.orDie);
        const next = started(yield* startNext({ projectId: world.projectId, label: "later" }));
        assert.strictEqual(key(next.itemRef), key(refOf(backlog.sourceId, "fd-c00001")));
        yield* world.launched(next.deliveryId);
      }),
    ),
  );

  it.live("starts nothing past an item Work lists but could not read", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* seed(world);
        // Two files claim one id: Work lists both, read-only, first in tasks.
        const duplicate = { id: "fd-d00001", title: "Duplicate", status: "todo", day: 9 } as const;
        yield* writeTasks(world, "tasks", [
          { ...duplicate, file: "fd-d00001-a" },
          { ...duplicate, file: "fd-d00001-b" },
        ]);
        const work = yield* WorkService.WorkService;
        const listed = yield* work
          .listItems(owner, { sourceId: world.itemRef.sourceId, statuses: ["todo"], limit: 2 })
          .pipe(Effect.orDie);
        assert.deepStrictEqual(
          listed.items.map(({ ref, invalid }) => [ref.itemId, invalid !== null]),
          [
            ["fd-d00001", true],
            ["fd-d00001", true],
          ],
        );

        // Both files are named, the one listed first ahead.
        assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
          type: "nothing_ready",
          incomplete: true,
          holding: {
            sourceId: world.itemRef.sourceId,
            source: "Tasks",
            item: {
              ref: refOf(world.itemRef.sourceId, "fd-d00001"),
              key: "fd-d00001",
              files: ["fd-d00001-a.md", "fd-d00001-b.md"],
              problem: "duplicate_id",
            },
          },
        });
        assert.deepStrictEqual(yield* deliveredItems(world), []);
      }),
    ),
  );
});

const CONFLICT = ["<<<<<<< HEAD", "Ours.", "=======", "Theirs.", ">>>>>>> other"].join("\n");

describe("FactoryService.startNext past finished task files", () => {
  const startsHarnessItem = (world: World) =>
    Effect.gen(function* () {
      const next = started(yield* startNext({ projectId: world.projectId }));
      assert.strictEqual(key(next.itemRef), key(world.itemRef));
      yield* world.launched(next.deliveryId);
    });

  const holds = (
    world: World,
    item: { id: string; files: ReadonlyArray<string>; problem: string },
  ) =>
    Effect.gen(function* () {
      const tasks = world.itemRef.sourceId;
      assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
        type: "nothing_ready",
        incomplete: true,
        holding: {
          sourceId: tasks,
          source: "Tasks",
          item: {
            ref: refOf(tasks, item.id),
            key: item.id,
            files: item.files,
            problem: item.problem,
          },
        },
      });
      assert.deepStrictEqual(yield* deliveredItems(world), []);
    });

  it.live("starts a Ready item past a done file with a conflict marker", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* writeTasks(world, "tasks", [
          { id: "fd-e00001", title: "Merged badly", status: "done", day: 9, body: CONFLICT },
        ]);
        const work = yield* WorkService.WorkService;
        const listed = yield* work
          .listItems(owner, { sourceId: world.itemRef.sourceId, limit: 100 })
          .pipe(Effect.orDie);
        // Its status still reads, so Work knows it is finished despite the marker.
        assert.deepStrictEqual(
          listed.items.map(({ ref, status, invalid }) => [ref.itemId, status, invalid?.code]),
          [
            ["fd-e00001", "done", "conflict_markers"],
            [world.itemRef.itemId, "todo", undefined],
          ],
        );
        yield* startsHarnessItem(world);
      }),
    ),
  );

  it.live("starts a Ready item past two finished files sharing an id", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* writeTasks(world, "tasks", [
          { id: "fd-e00002", title: "Twice", status: "done", day: 9, file: "fd-e00002-a" },
          { id: "fd-e00002", title: "Twice", status: "done", day: 8, file: "fd-e00002-b" },
        ]);
        yield* startsHarnessItem(world);
      }),
    ),
  );

  it.live("starts the one Ready item among more than 2,000 finished files", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const finished = FactoryService.NEXT_PAGES_PER_SOURCE * 100 + 1;
        yield* writeTasks(
          world,
          "tasks",
          Array.from({ length: finished }, (_, index) => ({
            id: `fd-f${String(index).padStart(5, "0")}`,
            title: `Finished ${index}`,
            status: "done" as const,
            day: 1 + (index % 28),
          })),
        );
        yield* startsHarnessItem(world);
      }),
    ),
  );

  it.live("still holds at a todo file with a conflict marker", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* writeTasks(world, "tasks", [
          { id: "fd-e00003", title: "Open, merged badly", status: "todo", day: 9, body: CONFLICT },
        ]);
        yield* holds(world, {
          id: "fd-e00003",
          files: ["fd-e00003.md"],
          problem: "conflict_markers",
        });
      }),
    ),
  );

  it.live("still holds when a finished and a todo file share an id", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* writeTasks(world, "tasks", [
          { id: "fd-e00004", title: "Twice", status: "done", day: 9, file: "fd-e00004-a" },
          { id: "fd-e00004", title: "Twice", status: "todo", day: 8, file: "fd-e00004-b" },
        ]);
        yield* holds(world, {
          id: "fd-e00004",
          files: ["fd-e00004-b.md", "fd-e00004-a.md"],
          problem: "duplicate_id",
        });
      }),
    ),
  );
});

describe("FactoryService.startNext with concurrent starts", () => {
  it.live("starts each item once when two calls run together", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const both = () =>
          Effect.all(
            [startNext({ projectId: world.projectId }), startNext({ projectId: world.projectId })],
            { concurrency: "unbounded" },
          );

        // One Ready item: one call starts it, the other finds nothing Ready.
        const one = yield* both();
        const oneStarted = one.filter((result) => result.type === "started");
        assert.lengthOf(oneStarted, 1);
        assert.deepStrictEqual(
          one.filter((result) => result.type !== "started"),
          [{ type: "nothing_ready", incomplete: false }],
        );
        for (const { delivery } of oneStarted) yield* world.launched(delivery.deliveryId);
        assert.deepStrictEqual(yield* deliveredItems(world), [key(world.itemRef)]);

        // Two more Ready items: each call starts a different one.
        const tasks = world.itemRef.sourceId;
        yield* writeTasks(world, "tasks", [
          { id: "fd-e00001", title: "First", status: "todo", day: 2 },
          { id: "fd-e00002", title: "Second", status: "todo", day: 1 },
        ]);
        const two = (yield* both()).map(started);
        for (const delivery of two) yield* world.launched(delivery.deliveryId);
        assert.deepStrictEqual(two.map(({ itemRef }) => key(itemRef)).toSorted(), [
          key(refOf(tasks, "fd-e00001")),
          key(refOf(tasks, "fd-e00002")),
        ]);
        assert.deepStrictEqual(
          (yield* deliveredItems(world)).toSorted(),
          [
            key(world.itemRef),
            key(refOf(tasks, "fd-e00001")),
            key(refOf(tasks, "fd-e00002")),
          ].toSorted(),
        );
      }),
    ),
  );

  it.live("goes on to the next Ready item when another start takes its pick first", () => {
    const faults: WorkFaults = { pageLimit: 2 };
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const factory = yield* FactoryService.FactoryService;
          const tasks = world.itemRef.sourceId;
          const first = refOf(tasks, "fd-f00001");
          yield* writeTasks(world, "tasks", [
            { id: "fd-f00001", title: "First", status: "todo", day: 1, created: 1 },
          ]);
          // The owner delivers the first Ready item just as this call's start of it begins.
          const owners: Array<FactoryService.FactoryDeliveryWithRuns> = [];
          faults.beforeStart = {
            ref: first,
            run: factory.start({ itemRef: first }).pipe(
              Effect.map((delivery) => void owners.push(delivery)),
              Effect.orDie,
            ),
          };

          const next = started(yield* startNext({ projectId: world.projectId }));
          assert.strictEqual(key(next.itemRef), key(world.itemRef));
          yield* world.launched(next.deliveryId);
          const [ownerDelivery] = owners;
          assert.isDefined(ownerDelivery);
          yield* world.launched(ownerDelivery!.deliveryId);
          // The first item has the owner's delivery alone.
          const deliveries = yield* factory.list({ projectId: world.projectId }).pipe(Effect.orDie);
          assert.deepStrictEqual(
            deliveries
              .map(({ deliveryId, itemRef }) => [deliveryId, key(itemRef)])
              .toSorted(([, left], [, right]) => left!.localeCompare(right!)),
            [
              [next.deliveryId, key(world.itemRef)],
              [ownerDelivery!.deliveryId, key(first)],
            ].toSorted(([, left], [, right]) => left!.localeCompare(right!)),
          );
        }),
      { work: faulty(faults) },
    );
  });
});

/** Sets the project's Deliveries at once, null for no limit, keeping its other settings. */
const deliveriesAtOnce = (projectId: ProjectId, maxActiveDeliveries: number | null) =>
  Effect.gen(function* () {
    const settings = yield* FactorySettings.FactorySettings;
    const current = yield* settings.get(projectId);
    yield* settings.set(projectId, {
      ...current,
      limits: { ...current.limits, maxActiveDeliveries },
    });
  }).pipe(Effect.orDie);

describe("FactoryService.startNext with Deliveries at once", () => {
  it.live("starts nothing while the project has its limit in progress, and none by default", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* FactoryService.FactoryService;
        const tasks = world.itemRef.sourceId;
        yield* writeTasks(world, "tasks", [
          { id: "fd-g00001", title: "First", status: "todo", day: 4 },
          { id: "fd-g00002", title: "Second", status: "todo", day: 3 },
          { id: "fd-g00003", title: "Third", status: "todo", day: 2 },
          { id: "fd-g00004", title: "Fourth", status: "todo", day: 1 },
        ]);
        const harness = yield* world.start;
        assert.isDefined(harness);

        // With no limit set, every call starts the next Ready item, however many are running.
        const first = started(yield* startNext({ projectId: world.projectId }));
        assert.strictEqual(key(first.itemRef), key(refOf(tasks, "fd-g00001")));
        yield* world.launched(first.deliveryId);
        const second = started(yield* startNext({ projectId: world.projectId }));
        assert.strictEqual(key(second.itemRef), key(refOf(tasks, "fd-g00002")));
        yield* world.launched(second.deliveryId);

        // At its limit the project starts nothing, and says how many are in progress.
        yield* deliveriesAtOnce(world.projectId, 3);
        const delivered = yield* deliveredItems(world);
        assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
          type: "at_limit",
          active: 3,
          limit: 3,
        });
        assert.deepStrictEqual(yield* deliveredItems(world), delivered);

        // A delivery the owner starts by hand is never limited.
        const byHand = yield* factory
          .start({ itemRef: refOf(tasks, "fd-g00004") })
          .pipe(Effect.orDie);
        yield* world.launched(byHand.deliveryId);
        assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
          type: "at_limit",
          active: 4,
          limit: 3,
        });

        // Below the limit the next Ready item starts.
        yield* deliveriesAtOnce(world.projectId, 5);
        const third = started(yield* startNext({ projectId: world.projectId }));
        assert.strictEqual(key(third.itemRef), key(refOf(tasks, "fd-g00003")));
        yield* world.launched(third.deliveryId);
      }),
    ),
  );

  it.live("starts one item when two calls at a limit of one run together", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* writeTasks(world, "tasks", [
          { id: "fd-g00005", title: "Another", status: "todo", day: 1 },
        ]);
        yield* deliveriesAtOnce(world.projectId, 1);

        const results = yield* Effect.all(
          [startNext({ projectId: world.projectId }), startNext({ projectId: world.projectId })],
          { concurrency: "unbounded" },
        );
        const starts = results.filter((result) => result.type === "started");
        assert.lengthOf(starts, 1);
        for (const { delivery } of starts) yield* world.launched(delivery.deliveryId);
        assert.deepStrictEqual(
          results.filter((result) => result.type !== "started"),
          [{ type: "at_limit", active: 1, limit: 1 }],
        );
        assert.lengthOf(yield* deliveredItems(world), 1);
      }),
    ),
  );

  it.live("counts only the project's own deliveries", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
        // A queued delivery of another project: in progress, and not this project's.
        yield* store
          .insert({
            deliveryId: FactoryDeliveryId.make("delivery-elsewhere"),
            projectId: ProjectId.make("project-elsewhere"),
            itemRef: refOf(world.itemRef.sourceId, "fd-x00001"),
            state: queuedDeliveryState({ branch: "work/elsewhere", baseRef: "HEAD" }),
          })
          .pipe(Effect.orDie);
        yield* deliveriesAtOnce(world.projectId, 1);

        const next = started(yield* startNext({ projectId: world.projectId }));
        assert.strictEqual(key(next.itemRef), key(world.itemRef));
        yield* world.launched(next.deliveryId);
        assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
          type: "at_limit",
          active: 1,
          limit: 1,
        });
      }),
    ),
  );
});

/** Three more Ready items in the harness's source, so four in all. */
const moreReady = (world: World) =>
  writeTasks(world, "tasks", [
    { id: "fd-g00001", title: "First", status: "todo", day: 3 },
    { id: "fd-g00002", title: "Second", status: "todo", day: 2 },
    { id: "fd-g00003", title: "Third", status: "todo", day: 1 },
  ]);

/** Starts the next Ready item and blocks it: its author's run fails at the author stage. */
const blockNext = (world: World) =>
  Effect.gen(function* () {
    const next = started(yield* startNext({ projectId: world.projectId }));
    const author = yield* world.launched(next.deliveryId);
    yield* world.endRun(author.runId, "failed");
    const state = yield* stateOf(next.deliveryId);
    assert.strictEqual(state.status, "blocked");
    assert.deepInclude(state, { stage: "author" });
    assert.strictEqual(state.block?.reason, "run_ended");
    return next;
  });

/** Rewrites a stored delivery's engine state, as a block at another reason or stage leaves it. */
const restate = (
  delivery: FactoryService.FactoryDeliveryWithRuns,
  change: (
    state: FactoryDeliveryStore.StoredFactoryDelivery["state"],
  ) => FactoryDeliveryStore.StoredFactoryDelivery["state"],
) =>
  Effect.gen(function* () {
    const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
    const state = yield* stateOf(delivery.deliveryId);
    yield* store.update(delivery.deliveryId, change(state));
  }).pipe(Effect.orDie);

describe("FactoryService.startNext leaves blocked deliveries out of the limit", () => {
  it.live("starts the next item past a blocked one, and counts only the running", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* FactoryService.FactoryService;
        yield* moreReady(world);
        const blocked = yield* blockNext(world);
        yield* deliveriesAtOnce(world.projectId, 1);

        // One blocked delivery holds no place: the next Ready item starts.
        const running = started(yield* startNext({ projectId: world.projectId }));
        assert.notStrictEqual(key(running.itemRef), key(blocked.itemRef));
        yield* world.launched(running.deliveryId);

        // One blocked and one running: the running one alone is counted.
        assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
          type: "at_limit",
          active: 1,
          limit: 1,
        });

        // The blocked delivery's own item is never picked again while it stands.
        yield* deliveriesAtOnce(world.projectId, null);
        const picked = [key(blocked.itemRef), key(running.itemRef)];
        for (const _ of [1, 2]) {
          const next = started(yield* startNext({ projectId: world.projectId }));
          assert.notInclude(picked, key(next.itemRef));
          picked.push(key(next.itemRef));
          yield* world.launched(next.deliveryId);
        }
        assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
          type: "nothing_ready",
          incomplete: false,
        });

        // With the blocked one cancelled, one running delivery fills a limit of one.
        yield* factory.cancel(blocked.deliveryId).pipe(Effect.orDie);
        for (const extra of picked.slice(2)) {
          const found = (yield* factory
            .list({ projectId: world.projectId })
            .pipe(Effect.orDie)).find(({ itemRef }) => key(itemRef) === extra);
          yield* factory.cancel(found!.deliveryId).pipe(Effect.orDie);
        }
        yield* drainFactory;
        yield* deliveriesAtOnce(world.projectId, 1);
        assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
          type: "at_limit",
          active: 1,
          limit: 1,
        });
      }),
    ),
  );
});

describe("FactoryService.startNext pauses on a shared block", () => {
  it.live.each(["resumed", "cancelled"] as const)(
    "starts nothing while two deliveries share a block, and the next item once one is %s",
    (unblock) =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const factory = yield* FactoryService.FactoryService;
          yield* moreReady(world);
          const first = yield* blockNext(world);
          const second = yield* blockNext(world);

          const paused = {
            type: "paused",
            reason: "run_ended",
            stage: "author",
            items: [key(first.itemRef), key(second.itemRef)],
          } as const;
          assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), paused);
          assert.deepStrictEqual(yield* deliveredItems(world), [...paused.items]);

          // A delivery started by hand from Work is not paused.
          const remaining = [
            world.itemRef,
            refOf(world.itemRef.sourceId, "fd-g00001"),
            refOf(world.itemRef.sourceId, "fd-g00002"),
            refOf(world.itemRef.sourceId, "fd-g00003"),
          ].filter((ref) => !paused.items.includes(key(ref)));
          const byHand = yield* factory.start({ itemRef: remaining[0]! }).pipe(Effect.orDie);
          yield* world.launched(byHand.deliveryId);
          assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), paused);

          if (unblock === "resumed") {
            yield* factory.resume(first.deliveryId).pipe(Effect.orDie);
          } else {
            yield* factory.cancel(first.deliveryId).pipe(Effect.orDie);
          }
          yield* drainFactory;
          assert.notStrictEqual((yield* stateOf(first.deliveryId)).status, "blocked");
          const next = started(yield* startNext({ projectId: world.projectId }));
          assert.strictEqual(key(next.itemRef), key(remaining[1]!));
          yield* world.launched(next.deliveryId);
        }),
      ),
  );

  it.live("reports the shared block before the project's limit", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* moreReady(world);
        const first = yield* blockNext(world);
        const second = yield* blockNext(world);
        // Neither counts against a limit of one, and still nothing starts.
        yield* deliveriesAtOnce(world.projectId, 1);
        assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
          type: "paused",
          reason: "run_ended",
          stage: "author",
          items: [key(first.itemRef), key(second.itemRef)],
        });
      }),
    ),
  );

  it.live.each<{
    readonly name: string;
    readonly vary: (
      blocked: readonly [
        FactoryService.FactoryDeliveryWithRuns,
        FactoryService.FactoryDeliveryWithRuns,
      ],
    ) => Effect.Effect<
      void,
      never,
      FactoryService.FactoryService | FactoryDeliveryStore.FactoryDeliveryStore
    >;
  }>([
    {
      name: "one block alone",
      vary: ([, second]) =>
        Effect.flatMap(FactoryService.FactoryService, (factory) =>
          factory.cancel(second.deliveryId).pipe(Effect.orDie, Effect.asVoid),
        ),
    },
    {
      name: "blocks for different reasons",
      vary: ([, second]) =>
        restate(second, (state) => ({ ...state, block: { reason: "verify_failed" } })),
    },
    {
      name: "blocks for the same reason at different stages",
      vary: ([, second]) => restate(second, (state) => ({ ...state, stage: "verify" })),
    },
    {
      name: "another project's blocks",
      vary: ([first, second]) =>
        Effect.gen(function* () {
          const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
          const factory = yield* FactoryService.FactoryService;
          const state = yield* stateOf(first.deliveryId);
          yield* factory.cancel(second.deliveryId).pipe(Effect.orDie);
          for (const itemId of ["fd-z00001", "fd-z00002"]) {
            yield* store
              .insert({
                deliveryId: FactoryDeliveryId.make(`delivery-elsewhere-${itemId}`),
                projectId: ProjectId.make("project-elsewhere"),
                itemRef: refOf(first.itemRef.sourceId, itemId),
                state,
              })
              .pipe(Effect.orDie);
          }
        }).pipe(Effect.orDie),
    },
  ])("starts the next Ready item past $name", ({ vary }) =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* moreReady(world);
        const first = yield* blockNext(world);
        const second = yield* blockNext(world);
        yield* vary([first, second]);
        yield* drainFactory;
        const next = started(yield* startNext({ projectId: world.projectId }));
        assert.notInclude([key(first.itemRef), key(second.itemRef)], key(next.itemRef));
        yield* world.launched(next.deliveryId);
      }),
    ),
  );
});

/** Sets the project's main check, null for none, keeping its other settings. */
const mainCheckCommand = (projectId: ProjectId, command: FactoryCommand | null) =>
  Effect.gen(function* () {
    const settings = yield* FactorySettings.FactorySettings;
    const current = yield* settings.get(projectId);
    yield* settings.set(projectId, { ...current, mainCheckCommand: command });
  }).pipe(Effect.orDie);

/** Records the project's last main check as passed or failed on `commit`. */
const mainChecked = (
  projectId: ProjectId,
  commit: string,
  passed: boolean,
  fixItem?: WorkItemRef,
) =>
  Effect.flatMap(FactorySettings.FactorySettings, (settings) =>
    settings.recordMainCheck(projectId, {
      commit,
      passed,
      code: passed ? 0 : 1,
      timedOut: false,
      finishedAt: "2026-12-01T00:00:00.000Z",
      logPath: `/state/fd-factory/main-check/${projectId}/main-check-${commit}.log`,
      ...(fixItem === undefined ? {} : { fixItem }),
    }),
  ).pipe(Effect.orDie);

describe("FactoryService.startNext in a project of several repositories", () => {
  it.live("starts a queued item under a parent like any other", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          yield* writeTasks(world, "tasks", [
            { id: "fd-e00001", title: "Epic", status: "done", day: 3, created: 1 },
            {
              id: "fd-c00001",
              title: "Ticket under the epic",
              status: "todo",
              day: 2,
              created: 1,
              parent: "fd-e00001",
            },
          ]);

          // The ticket sorts first and starts, though its epic's branch exists in no repository.
          const first = started(yield* startNext({ projectId: world.projectId }));
          const ticket = key(refOf(world.itemRef.sourceId, "fd-c00001"));
          assert.strictEqual(key(first.itemRef), ticket);
          assert.deepStrictEqual(
            first.state.repositories?.map(({ path }) => path.split("/").at(-1)),
            ["api", "web"],
          );
          yield* world.launched(first.deliveryId);
          assert.deepStrictEqual(yield* deliveredItems(world), [ticket]);
        }),
      { repositories: { names: ["api", "web"] } },
    ),
  );
});

describe("FactoryService.startNext with a main check", () => {
  it.live("starts only the failed main check's fix item while that check holds the queue", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const tasks = world.itemRef.sourceId;
        yield* writeTasks(world, "tasks", [
          { id: "fd-x00001", title: "Other", status: "todo", day: 3, created: 1 },
          { id: "fd-x00002", title: "Fix main", status: "todo", day: 1, created: 1 },
        ]);
        const fix = refOf(tasks, "fd-x00002");
        yield* mainCheckCommand(world.projectId, { executable: "vp", args: ["test", "run"] });
        yield* mainChecked(world.projectId, "c0ffee1", false, fix);

        const fixing = started(yield* startNext({ projectId: world.projectId }));
        assert.strictEqual(key(fixing.itemRef), key(fix));
        yield* world.launched(fixing.deliveryId);

        // The other item still waits for a check that passes.
        const delivered = yield* deliveredItems(world);
        assert.strictEqual((yield* startNext({ projectId: world.projectId })).type, "main_failing");
        assert.deepStrictEqual(yield* deliveredItems(world), delivered);

        yield* mainChecked(world.projectId, "c0ffee2", true);
        const next = started(yield* startNext({ projectId: world.projectId }));
        assert.strictEqual(key(next.itemRef), key(refOf(tasks, "fd-x00001")));
        yield* world.launched(next.deliveryId);
      }),
    ),
  );

  it.live("starts nothing while the last main check failed, until one passes", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* FactoryService.FactoryService;
        const tasks = world.itemRef.sourceId;
        yield* writeTasks(world, "tasks", [
          { id: "fd-m00001", title: "First", status: "todo", day: 3, created: 1 },
          { id: "fd-m00002", title: "Second", status: "todo", day: 2, created: 1 },
          { id: "fd-m00003", title: "Third", status: "todo", day: 1, created: 1 },
        ]);
        yield* mainCheckCommand(world.projectId, { executable: "vp", args: ["test", "run"] });
        yield* mainChecked(world.projectId, "c0ffee1", false);

        const delivered = yield* deliveredItems(world);
        assert.deepStrictEqual(yield* startNext({ projectId: world.projectId }), {
          type: "main_failing",
          commit: "c0ffee1",
          logPath: `/state/fd-factory/main-check/${world.projectId}/main-check-c0ffee1.log`,
        });
        assert.deepStrictEqual(yield* deliveredItems(world), delivered);

        // A delivery the owner starts by hand is not held.
        const byHand = yield* factory
          .start({ itemRef: refOf(tasks, "fd-m00003") })
          .pipe(Effect.orDie);
        yield* world.launched(byHand.deliveryId);

        // A later main check that passes ends the hold.
        yield* mainChecked(world.projectId, "c0ffee2", true);
        const next = started(yield* startNext({ projectId: world.projectId }));
        assert.strictEqual(key(next.itemRef), key(refOf(tasks, "fd-m00001")));
        yield* world.launched(next.deliveryId);

        // Failed again, but with the main check unset, nothing holds.
        yield* mainChecked(world.projectId, "c0ffee4", false);
        assert.strictEqual((yield* startNext({ projectId: world.projectId })).type, "main_failing");
        yield* mainCheckCommand(world.projectId, null);
        const after = started(yield* startNext({ projectId: world.projectId }));
        assert.strictEqual(key(after.itemRef), key(refOf(tasks, "fd-m00002")));
        yield* world.launched(after.deliveryId);
      }),
    ),
  );
});

/** Takes every branch name a new delivery of the item could use, as earlier work would. */
const takeEveryBranch = (world: World, ref: WorkItemRef, action: "take" | "free") =>
  Effect.gen(function* () {
    const work = yield* WorkService.WorkService;
    const item = yield* work.getItem(owner, { ref }).pipe(Effect.orDie);
    const base = workBranchName(item);
    for (let suffix = 1; suffix <= 100; suffix += 1) {
      const name = suffix === 1 ? base : `${base}-${suffix}`;
      yield* git(world.root, action === "take" ? ["branch", name] : ["branch", "-D", name]);
    }
  });

describe("FactoryService.startNext past an item that cannot start", () => {
  it.live(
    "skips it with its reason, waits before trying it again, and tries it once it changes",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const factory = yield* FactoryService.FactoryService;
          const tasks = world.itemRef.sourceId;
          const stuck = refOf(tasks, "fd-s00001");
          const behind = refOf(tasks, "fd-s00002");
          const last = refOf(tasks, "fd-s00003");
          const stuckTask = {
            id: "fd-s00001",
            title: "Stuck",
            status: "todo",
            labels: "auto",
            created: 1,
          } as const;
          yield* writeTasks(world, "tasks", [
            { ...stuckTask, day: 1 },
            { id: "fd-s00002", title: "Next", status: "todo", labels: "auto", day: 2, created: 2 },
            { id: "fd-s00003", title: "Last", status: "todo", labels: "auto", day: 3, created: 3 },
          ]);
          const next = { projectId: world.projectId, label: "auto" };
          yield* takeEveryBranch(world, stuck, "take");

          // The oldest item cannot have a branch; the same attempt starts the one behind it.
          const first = started(yield* startNext(next));
          assert.strictEqual(key(first.itemRef), key(behind));
          yield* world.launched(first.deliveryId);
          const [failure] = yield* factory.notStarted(world.projectId);
          assert.deepStrictEqual(
            failure === undefined
              ? undefined
              : { item: key(failure.itemRef), reason: failure.reason, failures: failure.failures },
            { item: key(stuck), reason: "branch", failures: 1 },
          );
          const { notStarting } = yield* factory.queue({ ...next, limit: 10 }).pipe(Effect.orDie);
          assert.deepStrictEqual(
            notStarting.flatMap((skip) =>
              skip.reason === "start_failed" ? [[key(skip.item.ref), skip.failure.reason]] : [],
            ),
            [[key(stuck), "branch"]],
          );

          // Right after, it is not tried again: the next item starts and its count stays.
          const second = started(yield* startNext(next));
          assert.strictEqual(key(second.itemRef), key(last));
          yield* world.launched(second.deliveryId);
          assert.strictEqual((yield* startNext(next)).type, "nothing_ready");
          assert.deepStrictEqual(
            (yield* factory.notStarted(world.projectId)).map(({ failures }) => failures),
            [1],
          );

          // Its branches free again, it still waits, until the item changes.
          yield* takeEveryBranch(world, stuck, "free");
          assert.strictEqual((yield* startNext(next)).type, "nothing_ready");
          yield* writeTasks(world, "tasks", [{ ...stuckTask, title: "Stuck, edited", day: 3 }]);
          const third = started(yield* startNext(next));
          assert.strictEqual(key(third.itemRef), key(stuck));
          yield* world.launched(third.deliveryId);
          assert.deepStrictEqual(yield* factory.notStarted(world.projectId), []);
        }),
      ),
  );

  it.live("skips an item whose parent cannot be read, and starts the one behind it", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* FactoryService.FactoryService;
        const tasks = world.itemRef.sourceId;
        const orphan = refOf(tasks, "fd-p00001");
        const behind = refOf(tasks, "fd-p00002");
        yield* writeTasks(world, "tasks", [
          {
            id: "fd-p00001",
            title: "Under a missing epic",
            status: "todo",
            labels: "auto",
            day: 1,
            created: 1,
            parent: "fd-p99999",
          },
          { id: "fd-p00002", title: "Next", status: "todo", labels: "auto", day: 2, created: 2 },
        ]);
        const next = { projectId: world.projectId, label: "auto" };

        const first = started(yield* startNext(next));
        assert.strictEqual(key(first.itemRef), key(behind));
        yield* world.launched(first.deliveryId);
        assert.deepStrictEqual(
          (yield* factory.notStarted(world.projectId)).map((failure) => [
            key(failure.itemRef),
            failure.reason,
            failure.failures,
          ]),
          [[key(orphan), "parent_branch", 1]],
        );
        assert.deepStrictEqual(yield* deliveredItems(world), [key(behind)]);
      }),
    ),
  );

  it.live("ends the attempt when the remote cannot be read for a parent's branch", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* FactoryService.FactoryService;
        const path = yield* Path.Path;
        yield* writeTasks(world, "tasks", [
          { id: "fd-q00009", title: "Epic", status: "todo", day: 3, created: 1 },
          {
            id: "fd-q00001",
            title: "Under the epic",
            status: "todo",
            labels: "auto",
            day: 1,
            created: 1,
            parent: "fd-q00009",
          },
          { id: "fd-q00002", title: "Next", status: "todo", labels: "auto", day: 2, created: 2 },
        ]);
        const unreachable = path.join(path.dirname(world.root), "no-such-remote.git");
        yield* git(world.root, ["remote", "set-url", "origin", unreachable]);

        // Every item would meet the same remote, so none is passed over for it.
        const refused = yield* Effect.flip(
          startNext({ projectId: world.projectId, label: "auto" }),
        );
        assert.deepStrictEqual(
          refused._tag === "ParentBranchError" ? refused.reason : refused._tag,
          "fetch_failed",
        );
        assert.deepStrictEqual(yield* factory.notStarted(world.projectId), []);
        assert.deepStrictEqual(yield* deliveredItems(world), []);
      }),
    ),
  );

  it.live("still ends the attempt on a failure that is not the item's", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* FactoryService.FactoryService;
        yield* git(world.root, ["remote", "remove", "origin"]);
        const refused = yield* Effect.flip(startNext({ projectId: world.projectId }));
        assert.strictEqual(refused._tag, "FactoryRemoteMissingError");
        assert.deepStrictEqual(yield* factory.notStarted(world.projectId), []);
        assert.deepStrictEqual(yield* deliveredItems(world), []);
      }),
    ),
  );
});

/**
 * `a.ts` and `b.ts` committed in the project, then the harness's item started, its author having
 * changed `a.ts` and added `new.ts` on its branch: one delivery in progress that touches both.
 */
const runningOnATs = (world: World) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const name of ["a.ts", "b.ts"]) {
      yield* fileSystem.writeFileString(path.join(world.root, name), "export {};\n");
    }
    yield* git(world.root, ["add", "-A"]);
    yield* git(world.root, [...identity, "commit", "--no-verify", "-m", "feat: add a and b"]);
    const running = yield* world.start;
    yield* fileSystem.writeFileString(
      path.join(running.worktreePath, "a.ts"),
      "export const a = 1;\n",
    );
    yield* fileSystem.writeFileString(path.join(running.worktreePath, "new.ts"), "export {};\n");
    yield* git(running.worktreePath, ["add", "-A"]);
    yield* git(running.worktreePath, [
      ...identity,
      "commit",
      "--no-verify",
      "-m",
      "feat: change a",
    ]);
    return running;
  }).pipe(Effect.orDie);

describe("FactoryService.startNext beside a running delivery", () => {
  it.live("starts the first item that names no file the running delivery touches", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* runningOnATs(world);
        const tasks = world.itemRef.sourceId;
        yield* writeTasks(world, "tasks", [
          {
            id: "fd-v00001",
            title: "Older on a",
            status: "todo",
            day: 2,
            created: 1,
            body: "Change `a.ts`.",
          },
          {
            id: "fd-v00002",
            title: "Newer on b",
            status: "todo",
            day: 1,
            created: 2,
            body: "Change [b](b.ts).",
          },
        ]);
        assert.strictEqual(yield* pickNext(world), key(refOf(tasks, "fd-v00002")));
        // The overlapping item is not held: it is next.
        assert.strictEqual(yield* pickNext(world), key(refOf(tasks, "fd-v00001")));
      }),
    ),
  );

  it.live("starts the oldest when every Ready item names a file the delivery touches", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* runningOnATs(world);
        const tasks = world.itemRef.sourceId;
        yield* writeTasks(world, "tasks", [
          {
            id: "fd-v00003",
            title: "Older",
            status: "todo",
            day: 2,
            created: 1,
            body: "Change `./a.ts:12` and `b.ts`.",
          },
          {
            id: "fd-v00004",
            title: "Newer",
            status: "todo",
            day: 1,
            created: 2,
            body: "Change `a.ts`.",
          },
        ]);
        assert.strictEqual(yield* pickNext(world), key(refOf(tasks, "fd-v00003")));
      }),
    ),
  );

  it.live("passes over no item that names no path, or only paths not in the checkout", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* runningOnATs(world);
        const tasks = world.itemRef.sourceId;
        yield* writeTasks(world, "tasks", [
          {
            id: "fd-v00011",
            title: "Names a",
            status: "todo",
            day: 4,
            created: 1,
            body: "Change `a.ts`.",
          },
          {
            id: "fd-v00005",
            title: "Names nothing",
            status: "todo",
            day: 3,
            created: 2,
            body: "Tidy up.",
          },
          // The running branch added `new.ts`, but the project's checkout has no such file.
          {
            id: "fd-v00006",
            title: "Names a new file",
            status: "todo",
            day: 2,
            created: 3,
            body: "Change `new.ts`.",
          },
          {
            id: "fd-v00007",
            title: "Names b",
            status: "todo",
            day: 1,
            created: 4,
            body: "Change `b.ts`.",
          },
        ]);
        assert.strictEqual(yield* pickNext(world), key(refOf(tasks, "fd-v00005")));
        assert.strictEqual(yield* pickNext(world), key(refOf(tasks, "fd-v00006")));
      }),
    ),
  );

  it.live("lists the queue in the order a next start tries it", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* FactoryService.FactoryService;
        yield* runningOnATs(world);
        const tasks = world.itemRef.sourceId;
        yield* writeTasks(world, "tasks", [
          {
            id: "fd-v00008",
            title: "On a",
            status: "todo",
            day: 3,
            created: 1,
            labels: "auto",
            body: "Change `a.ts`.",
          },
          {
            id: "fd-v00009",
            title: "On b",
            status: "todo",
            day: 2,
            created: 2,
            labels: "auto",
            body: "Change `b.ts`.",
          },
          { id: "fd-v00010", title: "Unnamed", status: "todo", day: 1, created: 3, labels: "auto" },
        ]);
        const input = { projectId: world.projectId, label: "auto" };
        const { queue } = yield* factory.queue({ ...input, limit: 10 }).pipe(Effect.orDie);
        assert.deepStrictEqual(
          queue.map(({ ref }) => key(ref)),
          [
            key(refOf(tasks, "fd-v00009")),
            key(refOf(tasks, "fd-v00010")),
            key(refOf(tasks, "fd-v00008")),
          ],
        );
        const next = started(yield* startNext(input));
        assert.strictEqual(key(next.itemRef), key(queue[0]!.ref));
        yield* world.launched(next.deliveryId);
        assert.deepStrictEqual(yield* factory.overlapping(world.projectId), [
          refOf(tasks, "fd-v00008"),
        ]);
      }),
    ),
  );
});
