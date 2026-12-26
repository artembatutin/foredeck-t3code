import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  FACTORY_AUTOPILOT_LABEL,
  FACTORY_NEEDS_OWNER_LABEL,
  type FactoryDelivery,
  FactoryDeliveryId,
} from "@t3tools/contracts/fd/factory";
import {
  WorkItemId,
  type WorkItemSummary,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";

import { workQueuePlaceLabel } from "../work-management/index.ts";
import { factoryQueuedPlaces, factoryUpNext, factoryWaitingOn } from "./upNext.ts";

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");

const item = (key: string, overrides: Partial<WorkItemSummary> = {}): WorkItemSummary => ({
  ref: { sourceId, itemId: WorkItemId.make(key) },
  kind: "markdown",
  key,
  title: `Item ${key}`,
  status: "todo",
  nativeStatus: null,
  blocked: false,
  priority: null,
  labels: [FACTORY_AUTOPILOT_LABEL],
  assignee: null,
  parent: null,
  blockedBy: [],
  url: null,
  updatedAt: null,
  createdAt: "2026-12-01T09:00:00.000Z",
  revision: "r1",
  invalid: null,
  ...overrides,
});

const delivery = (
  key: string,
  status: FactoryDelivery["status"],
  createdAt = "2026-12-02T09:00:00.000Z",
): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make(`delivery-${key}-${status}`),
  projectId: ProjectId.make("p1"),
  itemRef: { sourceId, itemId: WorkItemId.make(key) },
  childIds: [],
  status,
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt,
  updatedAt: createdAt,
});

const keys = (items: ReadonlyArray<WorkItemSummary>) => items.map(({ key }) => key);

describe("factoryUpNext", () => {
  it("lists high before medium before low before no priority", () => {
    const items = [
      item("none"),
      item("low", { priority: "low" }),
      item("high", { priority: "high" }),
      item("medium", { priority: "medium" }),
    ];
    expect(keys(factoryUpNext(items, []))).toEqual(["high", "medium", "low", "none"]);
  });

  it("lists the items Factory put last for overlapping files after the others it may pick", () => {
    const items = [
      item("blocked", { blocked: true }),
      item("old", { createdAt: "2026-11-01T09:00:00.000Z" }),
      item("middle", { createdAt: "2026-11-02T09:00:00.000Z" }),
      item("new", { createdAt: "2026-11-03T09:00:00.000Z" }),
    ];
    expect(keys(factoryUpNext(items, [], [item("old").ref]))).toEqual([
      "middle",
      "new",
      "old",
      "blocked",
    ]);
    // Past the first candidates a start compares, pick order holds.
    const many = Array.from({ length: 22 }, (_, index) =>
      item(`fd-${String(index).padStart(2, "0")}`, {
        createdAt: `2026-11-${String(index + 1).padStart(2, "0")}T09:00:00.000Z`,
      }),
    );
    expect(keys(factoryUpNext(many, [], [many[0]!.ref])).slice(18)).toEqual([
      "fd-19",
      "fd-00",
      "fd-20",
      "fd-21",
    ]);
  });

  it("lists the older item first within one priority, and one without a creation time last", () => {
    const { createdAt: _, ...undated } = item("undated", { priority: "high" });
    const items = [
      undated,
      item("newer", { priority: "high", createdAt: "2026-12-03T09:00:00.000Z" }),
      item("older", { priority: "high", createdAt: "2026-11-30T09:00:00.000Z" }),
    ];
    expect(keys(factoryUpNext(items, []))).toEqual(["older", "newer", "undated"]);
  });

  it("lists a blocked item after the ones Factory may pick, whatever its priority", () => {
    const items = [
      item("blocked-high", { priority: "high", blocked: true }),
      item("low", { priority: "low" }),
      item("blocked-low", { priority: "low", blocked: true }),
      item("none"),
    ];
    expect(keys(factoryUpNext(items, []))).toEqual(["low", "none", "blocked-high", "blocked-low"]);
  });

  it("lists a low item a queued high item waits on before a medium item", () => {
    const items = [
      item("medium", { priority: "medium", createdAt: "2026-11-01T09:00:00.000Z" }),
      item("low", { priority: "low" }),
      item("high", { priority: "high", blocked: true, blockedBy: [WorkItemId.make("low")] }),
    ];
    expect(keys(factoryUpNext(items, []))).toEqual(["low", "medium", "high"]);
    // A waiting item without the queue label lifts nothing.
    const unlabeled = [...items.slice(0, 2), { ...items[2]!, labels: [] }];
    expect(keys(factoryUpNext(unlabeled, []))).toEqual(["medium", "low"]);
  });

  it("leaves out what Factory would not start", () => {
    const items = [
      item("queued"),
      item("in-progress-status", { status: "in_progress" }),
      item("unlabeled", { labels: ["bug"] }),
      item("held", {
        held: { ended: "delivery", outcome: "stopped", at: "2026-12-02T09:00:00.000Z" },
      }),
      item("invalid", { invalid: { code: "unreadable", message: "Cannot read it." } }),
      item("delivering"),
    ];
    expect(keys(factoryUpNext(items, [delivery("delivering", "running")]))).toEqual(["queued"]);
  });

  it("keeps an item whose last delivery ended", () => {
    const items = [item("cancelled"), item("done")];
    const deliveries = [
      delivery("cancelled", "done", "2026-12-01T09:00:00.000Z"),
      delivery("cancelled", "cancelled", "2026-12-02T09:00:00.000Z"),
      delivery("done", "done"),
    ];
    expect(keys(factoryUpNext(items, deliveries))).toEqual(["cancelled", "done"]);
  });
});

describe("factoryQueuedPlaces", () => {
  const places = (
    items: ReadonlyArray<WorkItemSummary>,
    keyOf: (ref: WorkItemSummary["ref"]) => string | undefined = () => undefined,
  ) =>
    factoryQueuedPlaces(items, keyOf).map(
      ({ item, place }) => `${item.key} ${workQueuePlaceLabel(place)}`,
    );
  const undated = (key: string, overrides: Partial<WorkItemSummary>) => {
    const { createdAt: _createdAt, ...rest } = item(key, overrides);
    return rest;
  };

  it("orders the Queued group by priority, then oldest, whatever order it was listed in", () => {
    expect(
      places([
        item("fd-esz7fz", { priority: "medium", createdAt: "2026-12-03T09:00:00.000Z" }),
        item("fd-ve64z8", { priority: "medium", createdAt: "2026-12-02T09:00:00.000Z" }),
        item("fd-low001", { priority: "low", createdAt: "2026-11-01T09:00:00.000Z" }),
        item("fd-none01", { priority: null, createdAt: "2026-10-01T09:00:00.000Z" }),
        item("fd-high01", { priority: "high", createdAt: "2026-12-04T09:00:00.000Z" }),
        undated("fd-nodate", { priority: "high" }),
      ]),
    ).toEqual([
      "fd-high01 Queued 1st",
      "fd-nodate Queued 2nd",
      "fd-ve64z8 Queued 3rd",
      "fd-esz7fz Queued 4th",
      "fd-low001 Queued 5th",
      "fd-none01 Queued 6th",
    ]);
  });

  it("puts blocked items last, unnumbered, after the item blocking them", () => {
    const blocked = (key: string, blocker: string, priority: WorkItemSummary["priority"]) =>
      item(key, { blocked: true, blockedBy: [WorkItemId.make(blocker)], priority });
    const keyOf = (ref: { readonly itemId: string }) =>
      ref.itemId === "id-known" ? "fd-known1" : undefined;
    expect(
      places(
        [
          blocked("fd-block1", "id-known", "high"),
          item("fd-free01"),
          blocked("fd-block2", "id-unknown", "low"),
          item("fd-free02", { createdAt: "2026-12-05T09:00:00.000Z" }),
        ],
        keyOf,
      ),
    ).toEqual([
      "fd-free01 Queued 1st",
      "fd-free02 Queued 2nd",
      "fd-block1 Waits on fd-known1",
      "fd-block2 Waits on id-unknown",
    ]);
  });

  it("says which waiting item moved an item ahead of its own priority", () => {
    const waits = (key: string, blocker: string, priority: WorkItemSummary["priority"]) =>
      item(key, { blocked: true, blockedBy: [WorkItemId.make(blocker)], priority });
    expect(
      places(
        [
          item("fd-medium", { priority: "medium", createdAt: "2026-11-01T09:00:00.000Z" }),
          item("fd-low001", { priority: "low" }),
          item("fd-low002", { priority: "low" }),
          waits("fd-mid001", "fd-low002", "medium"),
          waits("fd-high01", "fd-low001", "high"),
        ],
        (ref) => ref.itemId,
      ),
    ).toEqual([
      "fd-low001 Queued 1st · before fd-high01",
      "fd-medium Queued 2nd",
      "fd-low002 Queued 3rd · before fd-mid001",
      "fd-high01 Waits on fd-low001",
      "fd-mid001 Waits on fd-low002",
    ]);
  });

  it("numbers nothing when every queued item is blocked", () => {
    expect(
      places([item("fd-block1", { blocked: true, blockedBy: [WorkItemId.make("x")] })]),
    ).toEqual(["fd-block1 Waits on x"]);
  });

  it("keeps an item waiting on its owner in place, unnumbered, and numbers the rest past it", () => {
    const owner = [FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL];
    expect(
      places([
        item("fd-medium", { priority: "medium" }),
        item("fd-owner1", { priority: "high", labels: owner }),
        item("fd-low001", { priority: "low" }),
        item("fd-owner2", { priority: "low", labels: owner }),
      ]),
    ).toEqual([
      "fd-owner1 Waits on you",
      "fd-medium Queued 1st",
      "fd-low001 Queued 2nd",
      "fd-owner2 Waits on you",
    ]);
  });

  it("numbers nothing when every free queued item waits on its owner", () => {
    expect(
      places([item("fd-owner1", { labels: [FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL] })]),
    ).toEqual(["fd-owner1 Waits on you"]);
  });
});

describe("factoryWaitingOn", () => {
  const keyOf = (ref: { readonly itemId: string }) =>
    ref.itemId === "id-b" ? "fd-b" : ref.itemId === "id-c" ? "fd-c" : undefined;

  it("names the first blocker it can name and counts the others", () => {
    const waiting = factoryWaitingOn(
      item("fd-x", {
        blocked: true,
        blockedBy: ["id-a", "id-b", "id-c"].map((id) => WorkItemId.make(id)),
      }),
      keyOf,
    );
    expect(waiting).toEqual({
      ref: { sourceId, itemId: WorkItemId.make("id-b") },
      key: "fd-b",
      more: 2,
    });
  });

  it("falls back to the first blocker's id, and is null with no blocker", () => {
    expect(factoryWaitingOn(item("fd-x", { blockedBy: [WorkItemId.make("id-z")] }), keyOf)).toEqual(
      { ref: { sourceId, itemId: WorkItemId.make("id-z") }, key: "id-z", more: 0 },
    );
    expect(factoryWaitingOn(item("fd-x"), keyOf)).toBeNull();
  });
});
