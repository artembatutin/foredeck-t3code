import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  FACTORY_AUTOPILOT_LABEL,
  type FactoryDelivery,
  FactoryDeliveryId,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { factoryItemHold, factoryItemSection } from "./itemSection.ts";

const environmentId = EnvironmentId.make("env-a");
const itemRef = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};
const author = ThreadId.make("thread-author");
const settings = Schema.decodeUnknownSync(FactoryProjectSettings);
const automatic = settings({ pipeline: { start: "automatic" } });

const delivery = (status: FactoryDelivery["status"]): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make("d1"),
  projectId: ProjectId.make("project-a"),
  itemRef,
  childIds: [],
  status,
  stage: { name: "author", kind: "agent" },
  rounds: { fix: 0, review: 0 },
  threads: { author },
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-12-06T04:20:00.000Z",
  updatedAt: "2026-12-06T04:30:00.000Z",
});

const hold = (
  overrides: {
    readonly deliveries?: ReadonlyArray<FactoryDelivery> | null;
    readonly labels?: ReadonlyArray<string>;
    readonly status?: "todo" | "in_progress" | "done";
    readonly queueLeadsFirst?: boolean;
  } = {},
) =>
  factoryItemHold({
    environmentId,
    itemRef,
    supported: true,
    connected: true,
    startPermitted: true,
    deliveries: overrides.deliveries === undefined ? [] : overrides.deliveries,
    started: [],
    item: { status: overrides.status ?? "todo", labels: overrides.labels ?? [] },
    settings: automatic,
    queueLeadsFirst: overrides.queueLeadsFirst ?? false,
  });

describe("factoryItemHold", () => {
  it.each([
    "queued",
    "running",
    "stopping",
    "stopped",
    "waiting",
    "blocked",
    "pr_open",
    "approved",
  ] as const)(
    "holds the item while its delivery is %s, and knows the threads it launched",
    (status) => {
      const answer = hold({ deliveries: [delivery(status)], status: "in_progress" });
      expect(answer).toMatchObject({ held: true, offersStart: false });
      expect(answer?.launched(author)).toBe(true);
      expect(answer?.launched(ThreadId.make("owner-thread"))).toBe(false);
    },
  );

  it("holds a queued item", () => {
    expect(hold({ labels: [FACTORY_AUTOPILOT_LABEL] })).toMatchObject({ held: true });
  });

  it.each(["done", "cancelled"] as const)("lets go once the delivery is %s", (status) => {
    expect(hold({ deliveries: [delivery(status)], status: "in_progress" })?.held).toBe(false);
  });

  it("offers its own start where the card shows Deliver again or Queue", () => {
    // Work's Start is the one start of an item never delivered, with or without the queue.
    expect(hold()?.offersStart).toBe(false);
    expect(hold({ labels: [FACTORY_AUTOPILOT_LABEL] })?.offersStart).toBe(false);
    expect(hold({ deliveries: [delivery("cancelled")], status: "in_progress" })?.offersStart).toBe(
      true,
    );
    // A done delivery offers no Deliver again, but a todo item can still be queued.
    expect(hold({ deliveries: [delivery("done")], status: "in_progress" })?.offersStart).toBe(
      false,
    );
    expect(hold({ deliveries: [delivery("done")] })?.offersStart).toBe(true);
    // A card that leads with Queue for an item never delivered offers it as its start.
    expect(hold({ queueLeadsFirst: true })?.offersStart).toBe(true);
    expect(hold({ queueLeadsFirst: true, status: "in_progress" })?.offersStart).toBe(false);
  });

  it("says nothing until the deliveries load", () => {
    expect(hold({ deliveries: null })).toBeNull();
  });
});

describe("Deliver again", () => {
  const section = (status: FactoryDelivery["status"]) =>
    factoryItemSection({
      environmentId,
      itemRef,
      supported: true,
      connected: true,
      deliveries: [delivery(status)],
      started: [],
      permitted: { start: true, stop: true, resume: true, cancel: true },
    });

  it("is not offered beside a done delivery, and stays beside a cancelled one", () => {
    expect(section("done")?.deliverAgain).toBe(false);
    expect(section("cancelled")?.deliverAgain).toBe(true);
  });
});
