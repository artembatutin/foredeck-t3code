import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";

import { factoryThreadDeliveries } from "./threadDeliveries.ts";

const itemRef = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-c7j28d"),
};
const FIRST = FactoryDeliveryId.make("d1");
const SECOND = FactoryDeliveryId.make("d2");

const delivery = (overrides: Partial<FactoryDelivery>): FactoryDelivery => ({
  deliveryId: FIRST,
  projectId: ProjectId.make("p1"),
  itemRef,
  childIds: [],
  status: "running",
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-12-05T09:00:00.000Z",
  updatedAt: "2026-12-05T09:00:00.000Z",
  ...overrides,
});

const run = (stage: FactoryDelivery["stageRuns"][number]["stage"], threadId: string) => ({
  stage,
  attempt: 1,
  outcome: null,
  threadId: ThreadId.make(threadId),
  startedAt: "2026-12-05T10:00:00.000Z",
});

const cancelled = delivery({
  deliveryId: FIRST,
  status: "cancelled",
  threads: { author: ThreadId.make("author-1") },
  stageRuns: [{ ...run("author", "author-1"), outcome: "cancelled" }],
});
const inProgress = delivery({
  deliveryId: SECOND,
  status: "running",
  createdAt: "2026-12-05T11:00:00.000Z",
  updatedAt: "2026-12-05T11:00:00.000Z",
  threads: { author: ThreadId.make("author-2"), reviewer: ThreadId.make("reviewer-2") },
  stageRuns: [
    run("plan", "planner-2"),
    run("author", "author-2"),
    run("verify", "verify-2"),
    run("review", "reviewer-2"),
  ],
});

describe("factoryThreadDeliveries", () => {
  const deliveryOf = factoryThreadDeliveries([cancelled, inProgress], itemRef);

  it("names the in-progress delivery's author thread as the latest delivery's author", () => {
    expect(deliveryOf(ThreadId.make("author-2"))).toEqual({
      deliveryId: SECOND,
      role: "Author",
      latest: true,
      listed: true,
      ended: null,
    });
  });

  it("puts the earlier delivery's thread in that delivery, not the latest", () => {
    expect(deliveryOf(ThreadId.make("author-1"))).toEqual({
      deliveryId: FIRST,
      role: "Author",
      latest: false,
      listed: false,
      ended: { outcome: "cancelled", at: "2026-12-05T09:00:00.000Z" },
    });
  });

  it("says a done delivery was delivered, when it last changed", () => {
    const done = delivery({
      status: "done",
      updatedAt: "2026-12-06T12:00:00.000Z",
      threads: { author: ThreadId.make("author-1") },
    });
    expect(factoryThreadDeliveries([done], itemRef)(ThreadId.make("author-1"))?.ended).toEqual({
      outcome: "delivered",
      at: "2026-12-06T12:00:00.000Z",
    });
  });

  it("answers nothing for a thread of no delivery", () => {
    expect(deliveryOf(ThreadId.make("chat-thread"))).toBeNull();
  });

  it("names planner and reviewer threads by role, and others by their stage", () => {
    expect(deliveryOf(ThreadId.make("planner-2"))?.role).toBe("Planner");
    expect(deliveryOf(ThreadId.make("reviewer-2"))?.role).toBe("Reviewer");
    expect(deliveryOf(ThreadId.make("verify-2"))?.role).toBe("Verify");
  });

  it("names a review thread by its round, and no other thread", () => {
    expect(deliveryOf(ThreadId.make("reviewer-2"))?.name).toBe("Review 1");
    expect(deliveryOf(ThreadId.make("author-2"))?.name).toBeUndefined();
    expect(deliveryOf(ThreadId.make("verify-2"))?.name).toBeUndefined();
    const rounds = delivery({
      threads: { reviewer: ThreadId.make("reviewer-3") },
      stageRuns: [
        { ...run("review", "reviewer-3"), reviewNumber: 1 },
        { ...run("review", "reviewer-3"), attempt: 2, reviewNumber: 2 },
        { ...run("review", "review-1"), reviewNumber: 1 },
      ],
    });
    const named = factoryThreadDeliveries([rounds], itemRef);
    // A thread that ran several reviews is named for the newest.
    expect(named(ThreadId.make("reviewer-3"))).toMatchObject({
      role: "Reviewer",
      name: "Review 2",
    });
    expect(named(ThreadId.make("review-1"))).toMatchObject({ role: "Reviewer", name: "Review 1" });
  });

  it("ignores deliveries of other items", () => {
    const other = delivery({
      deliveryId: FactoryDeliveryId.make("d3"),
      itemRef: { ...itemRef, itemId: WorkItemId.make("fd-other") },
      threads: { author: ThreadId.make("author-3") },
    });
    expect(factoryThreadDeliveries([other], itemRef)(ThreadId.make("author-3"))).toBeNull();
  });
});
