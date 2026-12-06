import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import {
  FACTORY_AUTOPILOT_LABEL,
  type FactoryDelivery,
  FactoryDeliveryId,
} from "@t3tools/contracts/fd/factory";
import {
  WorkItemId,
  type WorkItemSummary,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";

import { factoryUpNext } from "./upNext.ts";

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
