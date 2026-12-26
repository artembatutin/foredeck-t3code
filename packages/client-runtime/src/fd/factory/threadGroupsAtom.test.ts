import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  type FactoryDelivery,
  FactoryDeliveryId,
  type FactoryDeliveryListInput,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { threadKey } from "../../state/entities.ts";
import { v2Now, v2ThreadShell } from "../../state/orchestrationV2TestFixtures.ts";
import { FACTORY_FLEET_INPUT } from "./fleet.ts";
import { createFactoryThreadGroupsAtom, FACTORY_GROUPED_ENDED_MAX } from "./threadGroups.ts";

const ENV = EnvironmentId.make("env-1");
const launch = (deliveryId: string, effect: number) =>
  ThreadId.make(`factory-thread:${deliveryId}:${effect}`);

const delivery = (deliveryId: string, status: FactoryDelivery["status"]): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make(deliveryId),
  projectId: ProjectId.make("p1"),
  itemRef: {
    sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
    itemId: WorkItemId.make(`fd-${deliveryId}`),
  },
  childIds: [],
  status,
  rounds: { fix: 0, review: 0 },
  threads: { author: launch(deliveryId, 1), reviewer: launch(deliveryId, 2) },
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-12-05T09:00:00.000Z",
  updatedAt: "2026-12-05T09:00:00.000Z",
});

/** A shell made `minute` minutes into the day, so later minutes are newer threads. */
const shell = (
  threadId: ThreadId,
  minute: number,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell => ({
  ...v2ThreadShell,
  id: threadId,
  createdAt: DateTime.add(v2Now, { minutes: minute }),
  ...overrides,
});

const threadsOf = (deliveryId: string, minute: number) => [
  shell(launch(deliveryId, 1), minute),
  shell(launch(deliveryId, 2), minute),
];

const indexOf = (threads: ReadonlyArray<OrchestrationV2ThreadShell>) =>
  new Map(threads.map((thread) => [thread.id, thread] as const));

function harness(input: {
  readonly active: ReadonlyArray<FactoryDelivery>;
  readonly ended: ReadonlyArray<FactoryDelivery>;
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly factorySupported?: boolean;
}) {
  const listInputs: Array<FactoryDeliveryListInput> = [];
  const endedReads: Array<string> = [];
  const endedById = new Map(input.ended.map((ended) => [ended.deliveryId, ended] as const));
  const activeAtom = Atom.make(AsyncResult.success({ deliveries: input.active }));
  const endedFamily = Atom.family((deliveryId: FactoryDeliveryId) => {
    endedReads.push(deliveryId);
    const ended = endedById.get(deliveryId);
    return Atom.make(
      ended === undefined
        ? AsyncResult.initial<FactoryDelivery>()
        : AsyncResult.success<FactoryDelivery>(ended),
    );
  });
  const supported = Atom.make(input.factorySupported ?? true);
  const index = Atom.make<ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>>(
    indexOf(input.threads),
  );
  const groupsAtom = createFactoryThreadGroupsAtom({
    environmentsAtom: Atom.make([{ environmentId: ENV, connectionState: "connected" as const }]),
    factory: {
      supported: () => supported,
      deliveries: ({ input: listInput }) => {
        listInputs.push(listInput);
        return activeAtom;
      },
      endedDelivery: ({ input: refInput }) => endedFamily(refInput.deliveryId),
    },
    threadIndex: () => index,
    hiddenThreadKeysAtom: Atom.make((): ReadonlySet<string> => new Set()),
  });
  const registry = AtomRegistry.make();
  const unmount = registry.mount(groupsAtom);
  return {
    listInputs,
    endedReads,
    groups: () => registry.get(groupsAtom),
    setThreads: (threads: ReadonlyArray<OrchestrationV2ThreadShell>) =>
      registry.set(index, indexOf(threads)),
    [Symbol.dispose]: unmount,
  };
}

const authorKey = (deliveryId: string) =>
  threadKey({ environmentId: ENV, threadId: launch(deliveryId, 1) });

describe("createFactoryThreadGroupsAtom", () => {
  it("reads the active deliveries with the fleet's input, never the whole history", () => {
    using reads = harness({
      active: [delivery("a1", "running")],
      ended: [],
      threads: threadsOf("a1", 0),
    });
    expect([...reads.groups().byAuthor.keys()]).toEqual([authorKey("a1")]);
    expect(reads.listInputs.length).toBeGreaterThan(0);
    expect(reads.listInputs.every((listInput) => listInput === FACTORY_FLEET_INPUT)).toBe(true);
  });

  it("reads in full only the newest ended deliveries the list holds threads of", () => {
    const ended = Array.from({ length: FACTORY_GROUPED_ENDED_MAX + 3 }, (_, minute) =>
      delivery(`e${minute}`, "done"),
    );
    const archived = delivery("archived", "done");
    using reads = harness({
      active: [delivery("a1", "running")],
      ended: [...ended, archived],
      threads: [
        ...threadsOf("a1", 100),
        ...ended.flatMap((_, minute) => threadsOf(`e${minute}`, minute)),
        ...threadsOf("archived", 99).map((thread) => ({ ...thread, archivedAt: v2Now })),
        shell(ThreadId.make("thread-own"), 98),
      ],
    });
    const newest = ended.slice(-FACTORY_GROUPED_ENDED_MAX).map((read) => read.deliveryId);
    expect(reads.endedReads.toSorted()).toEqual(newest.toSorted());
    const authors = new Set(reads.groups().byAuthor.keys());
    expect(authors.has(authorKey(`e${FACTORY_GROUPED_ENDED_MAX + 2}`))).toBe(true);
    // Past the cap, an ended delivery's threads keep their own rows.
    expect(authors.has(authorKey("e0"))).toBe(false);
    expect(
      reads.groups().authorOf.has(threadKey({ environmentId: ENV, threadId: launch("e0", 2) })),
    ).toBe(false);
  });

  it("keeps an unsettled delivery's group when newer settled threads arrive after it", () => {
    const cancelled = delivery("cancelled", "cancelled");
    const settledAt = DateTime.add(v2Now, { minutes: 1 });
    const settled = Array.from({ length: FACTORY_GROUPED_ENDED_MAX }, (_, index) =>
      delivery(`s${index}`, "done"),
    );
    const settledThreads = settled.flatMap((_, index) =>
      threadsOf(`s${index}`, 100 + index).map((thread) => ({
        ...thread,
        settledOverride: "settled" as const,
        settledAt,
      })),
    );
    const cancelledThreads = threadsOf("cancelled", 0);
    using reads = harness({
      active: [],
      ended: [cancelled, ...settled],
      threads: cancelledThreads,
    });
    const reviewerKey = threadKey({ environmentId: ENV, threadId: launch("cancelled", 2) });
    expect(reads.groups().authorOf.get(reviewerKey)).toBe(authorKey("cancelled"));

    reads.setThreads([...cancelledThreads, ...settledThreads]);
    expect(reads.groups().authorOf.get(reviewerKey)).toBe(authorKey("cancelled"));
    expect(reads.groups().byAuthor.size).toBe(FACTORY_GROUPED_ENDED_MAX);
  });

  it("walks no delivery on a thread shell's tick, yet follows a grouped thread's state", () => {
    let walks = 0;
    const walked = delivery("a1", "running");
    const runs = [
      {
        stage: "review" as const,
        attempt: 1,
        outcome: null,
        threadId: launch("a1", 2),
        startedAt: "2026-12-05T10:00:00.000Z",
      },
    ];
    Object.defineProperty(walked, "stageRuns", {
      enumerable: true,
      get: () => {
        walks += 1;
        return runs;
      },
    });
    const threads = threadsOf("a1", 0);
    using reads = harness({ active: [walked], ended: [], threads });
    const before = reads.groups();
    const walksBefore = walks;
    expect(before.byAuthor.get(authorKey("a1"))?.threads[0]?.waitsOnOwner).toBe(false);

    const [author, reviewer] = threads;
    reads.setThreads([
      { ...author!, updatedAt: DateTime.add(v2Now, { seconds: 1 }) },
      { ...reviewer! },
    ]);
    expect(reads.groups()).toBe(before);
    expect(walks).toBe(walksBefore);

    reads.setThreads([
      author!,
      {
        ...reviewer!,
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("question"),
          kind: "user_input",
          createdAt: v2Now,
        },
      },
    ]);
    expect(reads.groups().byAuthor.get(authorKey("a1"))?.threads[0]?.waitsOnOwner).toBe(true);
  });
});

describe("createFactoryThreadGroupsAtom with a scheduled task's runs", () => {
  const TASK = ScheduledTaskId.make("release-loop");
  const run = (id: string, minute: number, overrides: Partial<OrchestrationV2ThreadShell> = {}) =>
    shell(ThreadId.make(id), minute, { scheduledTaskId: TASK, ...overrides });
  const key = (id: string) => threadKey({ environmentId: ENV, threadId: ThreadId.make(id) });

  it("stacks the runs under the newest one where the environment has no Factory", () => {
    using reads = harness({
      active: [],
      ended: [],
      factorySupported: false,
      threads: [run("run-1", 1), run("run-3", 3), run("run-2", 2), shell(ThreadId.make("own"), 4)],
    });
    const stack = reads.groups().byAuthor.get(key("run-3"));
    expect(stack?.kind).toBe("scheduledTask");
    expect(stack?.threads.map((grouped) => grouped.threadId)).toEqual([
      ThreadId.make("run-2"),
      ThreadId.make("run-1"),
    ]);
    expect([...reads.groups().authorOf.keys()].toSorted()).toEqual([key("run-1"), key("run-2")]);
  });

  it("keeps a failed run on its own row until it is settled", () => {
    const failed = run("run-3", 3, { status: "failed" });
    using reads = harness({
      active: [],
      ended: [],
      threads: [run("run-1", 1), run("run-2", 2), failed],
    });
    expect(reads.groups().byAuthor.get(key("run-2"))?.threads.length).toBe(1);
    expect(reads.groups().authorOf.has(key("run-3"))).toBe(false);

    reads.setThreads([run("run-1", 1), run("run-2", 2), { ...failed, settledOverride: "settled" }]);
    expect(reads.groups().byAuthor.get(key("run-3"))?.threads.length).toBe(2);
  });

  it("leaves archived runs, other tasks' runs and a delivery's threads out of the stack", () => {
    const deliveryRuns = threadsOf("a1", 10).map((thread) => ({
      ...thread,
      scheduledTaskId: TASK,
    }));
    using reads = harness({
      active: [delivery("a1", "running")],
      ended: [],
      threads: [
        ...deliveryRuns,
        run("run-1", 1),
        run("run-2", 2),
        run("archived", 3, { archivedAt: v2Now }),
        run("other-task", 4, { scheduledTaskId: ScheduledTaskId.make("other") }),
      ],
    });
    const stack = reads.groups().byAuthor.get(key("run-2"));
    expect(stack?.threads.map((grouped) => grouped.threadId)).toEqual([ThreadId.make("run-1")]);
    expect(reads.groups().byAuthor.get(authorKey("a1"))?.kind).toBe("delivery");
  });
});
