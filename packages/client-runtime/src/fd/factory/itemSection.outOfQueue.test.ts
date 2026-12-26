import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  FACTORY_AUTOPILOT_LABEL,
  type FactoryDelivery,
  FactoryDeliveryId,
} from "@t3tools/contracts/fd/factory";
import {
  type WorkHeldResult,
  WorkItemId,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { factoryItemSection, factoryQueuedAgainText } from "./itemSection.ts";
import { factoryQueuedItemLine } from "./section.ts";

const environmentId = EnvironmentId.make("env-a");
const itemRef = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};
const cancelledAt = "2026-12-06T04:30:00.000Z";
const nowMs = Date.parse("2026-12-06T04:38:00.000Z");

const cancelled: FactoryDelivery = {
  deliveryId: FactoryDeliveryId.make("d1"),
  projectId: ProjectId.make("project-a"),
  itemRef,
  childIds: [],
  status: "cancelled",
  stage: { name: "author", kind: "agent" },
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-12-06T04:20:00.000Z",
  updatedAt: cancelledAt,
};

const heldCancelled: WorkHeldResult = { ended: "delivery", outcome: "stopped", at: cancelledAt };

const section = (
  overrides: {
    readonly delivery?: FactoryDelivery;
    readonly held?: WorkHeldResult | undefined;
    readonly status?: "todo" | "in_progress" | "done";
    readonly labels?: ReadonlyArray<string>;
    readonly startsAutomatically?: boolean | undefined;
    readonly queueAgainPermitted?: boolean;
  } = {},
) =>
  factoryItemSection({
    environmentId,
    itemRef,
    supported: true,
    connected: true,
    deliveries: [overrides.delivery ?? cancelled],
    started: [],
    permitted: { start: true, stop: true, resume: true, cancel: true },
    item: {
      status: overrides.status ?? "todo",
      nativeStatus: null,
      assignee: null,
      labels: overrides.labels ?? [FACTORY_AUTOPILOT_LABEL],
      ...("held" in overrides
        ? overrides.held === undefined
          ? {}
          : { held: overrides.held }
        : { held: heldCancelled }),
    },
    startsAutomatically: "startsAutomatically" in overrides ? overrides.startsAutomatically : true,
    queueAgainPermitted: overrides.queueAgainPermitted ?? true,
    nowMs,
  });

describe("a cancelled delivery that holds its item out of the queue", () => {
  it("says when and where it was cancelled and that the item is out of the queue", () => {
    expect(section()?.outOfQueue).toEqual({
      when: "8m ago, in Author",
      line: "Out of the queue until you queue or deliver it again.",
      queueAgain: true,
    });
    const { stage: _stage, ...unstaged } = cancelled;
    expect(section({ delivery: unstaged })?.outOfQueue?.when).toBe("8m ago");
  });

  it("leads with Queue only with automatic start, the queue label and the grant", () => {
    expect(section()?.outOfQueue?.queueAgain).toBe(true);
    // Otherwise Deliver again stands alone.
    expect(section({ labels: ["backend"] })?.outOfQueue?.queueAgain).toBe(false);
    expect(section({ startsAutomatically: false })?.outOfQueue?.queueAgain).toBe(false);
    expect(section({ startsAutomatically: undefined })?.outOfQueue?.queueAgain).toBe(false);
    expect(section({ queueAgainPermitted: false })?.outOfQueue?.queueAgain).toBe(false);
    expect(section({ labels: ["backend"] })?.deliverAgain).toBe(true);
  });

  it("is not out of the queue once the held result is released, or for another result", () => {
    expect(section({ held: undefined })?.outOfQueue).toBeNull();
    expect(
      section({ held: { ended: "thread", outcome: "stopped", at: cancelledAt } })?.outOfQueue,
    ).toBeNull();
    expect(section({ status: "done" })?.outOfQueue).toBeNull();
    expect(
      section({
        delivery: { ...cancelled, status: "done" },
        held: { ended: "delivery", outcome: "finished", at: cancelledAt },
      })?.outOfQueue,
    ).toBeNull();
  });

  it("answers Queue with the item's key", () => {
    expect(factoryQueuedAgainText("fd-7k3qa2")).toBe("fd-7k3qa2 queued again");
  });
});

describe("factoryQueuedItemLine", () => {
  it("says a queued item with an open thread starts once that thread is settled", () => {
    expect(factoryQueuedItemLine({ openThread: true, waiting: "Up next." })).toBe(
      "Queued. It starts once its open thread is settled.",
    );
  });

  it("says what a queued item without an open thread waits for", () => {
    expect(factoryQueuedItemLine({ openThread: false, waiting: "Up next." })).toBe(
      "Queued. Up next.",
    );
    expect(factoryQueuedItemLine({ openThread: false, waiting: null })).toBe("Queued.");
  });

  it("says a queued item waiting on its owner starts only once they remove the label", () => {
    const waitsOnYou =
      "Queued, but it waits on you. Factory starts it once you remove needs-owner.";
    expect(
      factoryQueuedItemLine({ needsOwner: true, openThread: false, waiting: "Up next." }),
    ).toBe(waitsOnYou);
    expect(factoryQueuedItemLine({ needsOwner: true, openThread: true, waiting: null })).toBe(
      waitsOnYou,
    );
  });
});
