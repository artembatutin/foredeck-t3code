import { describe, expect, it } from "@effect/vitest";
import type { FactoryDeliveryId, FactoryNextAttempt } from "@t3tools/contracts/fd/factory";

import {
  factoryDeliveriesInProgress,
  factoryNextStatusFromMainCheck,
  factoryNextStatusText,
  factoryOwnersMoveInProgress,
  factoryQueuedItemStatusText,
  factoryQueuedItems,
} from "./nextStatus.ts";

const after = (attempt: FactoryNextAttempt) => ({
  attempt,
  finishedAt: "2026-12-05T10:00:00.000Z",
});

describe("factoryNextStatusText", () => {
  it("says nothing before any attempt or after one that started an item", () => {
    expect(factoryNextStatusText(null)).toBeNull();
    expect(factoryNextStatusText(undefined)).toBeNull();
    expect(factoryNextStatusText(after({ type: "started" }))).toBeNull();
  });

  it("says no Ready item is queued when the listing was whole", () => {
    expect(factoryNextStatusText(after({ type: "nothing_ready", incomplete: false }))).toBe(
      "No Ready item is labeled autopilot.",
    );
  });

  it("points at Work when a source could not be listed whole", () => {
    expect(factoryNextStatusText(after({ type: "nothing_ready", incomplete: true }))).toBe(
      "A Work source could not be read completely, so nothing starts. Check the source in Work.",
    );
  });

  it("counts the deliveries in progress against the limit", () => {
    expect(factoryNextStatusText(after({ type: "at_limit", active: 1, limit: 1 }))).toBe(
      "Waiting for a delivery to finish (1 of 1 in progress).",
    );
    expect(factoryNextStatusText(after({ type: "at_limit", active: 3, limit: 2 }))).toBe(
      "Waiting for deliveries to finish (3 in progress, 2 at once).",
    );
    expect(
      factoryNextStatusText(after({ type: "at_limit", active: 1, limit: 1 }), undefined, true),
    ).toBe("Waiting for a delivery that needs you.");
    expect(
      factoryNextStatusText(after({ type: "at_limit", active: 3, limit: 2 }), undefined, true),
    ).toBe("Waiting for a delivery that needs you.");
  });

  it("changes no other sentence for a delivery that needs the owner", () => {
    const others: ReadonlyArray<FactoryNextAttempt> = [
      { type: "started" },
      { type: "nothing_ready", incomplete: false },
      { type: "nothing_ready", incomplete: true },
      { type: "paused", reason: "verify_failed", stage: "verify" },
      { type: "main_failing" },
      { type: "main_checking", commit: null },
    ];
    for (const attempt of others) {
      expect(factoryNextStatusText(after(attempt), undefined, true)).toBe(
        factoryNextStatusText(after(attempt)),
      );
    }
  });

  it("names the stage deliveries are blocked at alike", () => {
    expect(
      factoryNextStatusText(after({ type: "paused", reason: "verify_failed", stage: "verify" })),
    ).toBe(
      "On hold: deliveries are blocked for the same reason at Verify. Resume or cancel one of them.",
    );
    expect(factoryNextStatusText(after({ type: "paused", reason: "run_ended", stage: null }))).toBe(
      "On hold: deliveries are blocked for the same reason at Unknown stage. Resume or cancel one of them.",
    );
  });

  it("holds on a failed main check in the words the main check notice uses", () => {
    expect(factoryNextStatusText(after({ type: "main_failing" }))).toBe(
      "Automatic and scheduled starts are on hold because the last main check failed.",
    );
  });

  it("tells a sentence from the main check apart from the other waits", () => {
    expect(factoryNextStatusFromMainCheck(after({ type: "main_failing" }))).toBe(true);
    expect(factoryNextStatusFromMainCheck(after({ type: "main_checking", commit: null }))).toBe(
      true,
    );
    expect(factoryNextStatusFromMainCheck(after({ type: "at_limit", active: 1, limit: 1 }))).toBe(
      false,
    );
    expect(
      factoryNextStatusFromMainCheck(
        after({ type: "paused", reason: "verify_failed", stage: "verify" }),
      ),
    ).toBe(false);
    expect(
      factoryNextStatusFromMainCheck(after({ type: "nothing_ready", incomplete: false })),
    ).toBe(false);
    expect(factoryNextStatusFromMainCheck(after({ type: "started" }))).toBe(false);
    expect(factoryNextStatusFromMainCheck(null)).toBe(false);
    expect(factoryNextStatusFromMainCheck(undefined)).toBe(false);
  });

  it("waits for a running main check, on its short commit once known", () => {
    expect(factoryNextStatusText(after({ type: "main_checking", commit: null }))).toBe(
      "Waiting for the main check to finish.",
    );
    expect(
      factoryNextStatusText(
        after({ type: "main_checking", commit: "8511c96f0d2e4b1a9c3d5e7f8a9b0c1d2e3f4a5b" }),
      ),
    ).toBe("Waiting for the main check on 8511c96 to finish.");
  });
});

describe("factoryQueuedItemStatusText", () => {
  const item = { updatedAt: "2026-12-05T09:59:55.000Z" };

  it("says nothing of a whole listing that found nothing Ready, since the queued item is Ready", () => {
    expect(
      factoryQueuedItemStatusText(after({ type: "nothing_ready", incomplete: false }), item, 0),
    ).toBeNull();
  });

  it("keeps the sentence of a listing that could not be read whole", () => {
    expect(
      factoryQueuedItemStatusText(after({ type: "nothing_ready", incomplete: true }), item, 0),
    ).toBe(
      "A Work source could not be read completely, so nothing starts. Check the source in Work.",
    );
  });

  it("says nothing of an attempt made before the item last changed", () => {
    expect(
      factoryQueuedItemStatusText(
        after({ type: "main_failing" }),
        { updatedAt: "2026-12-05T10:00:05.000Z" },
        0,
      ),
    ).toBeNull();
  });

  it("keeps the sentence of an attempt newer than the item's last change", () => {
    expect(factoryQueuedItemStatusText(after({ type: "main_failing" }), item, 0)).toBe(
      "Automatic and scheduled starts are on hold because the last main check failed.",
    );
    expect(
      factoryQueuedItemStatusText(after({ type: "main_failing" }), { updatedAt: null }, 0),
    ).toBe("Automatic and scheduled starts are on hold because the last main check failed.");
  });

  it("drops a wait for the limit once fewer deliveries are in progress than it allows", () => {
    const atLimit = after({ type: "at_limit", active: 1, limit: 1 });
    expect(factoryQueuedItemStatusText(atLimit, item, 0)).toBeNull();
    expect(factoryQueuedItemStatusText(atLimit, item, 1)).toBe(
      "Waiting for a delivery to finish (1 of 1 in progress).",
    );
    expect(factoryQueuedItemStatusText(atLimit, item, null)).toBe(
      "Waiting for a delivery to finish (1 of 1 in progress).",
    );
  });

  it("says nothing without an attempt", () => {
    expect(factoryQueuedItemStatusText(null, item, 0)).toBeNull();
  });

  it("names a wait on a delivery that needs the owner", () => {
    const atLimit = after({ type: "at_limit", active: 1, limit: 1 });
    expect(factoryQueuedItemStatusText(atLimit, item, 1, undefined, true)).toBe(
      "Waiting for a delivery that needs you.",
    );
  });

  it("names the owner only when a counted delivery waits on them", () => {
    const atLimit = after({ type: "at_limit", active: 1, limit: 1 });
    const sentence = (deliveries: Parameters<typeof factoryOwnersMoveInProgress>[0]) =>
      factoryQueuedItemStatusText(
        atLimit,
        item,
        factoryDeliveriesInProgress(deliveries),
        undefined,
        factoryOwnersMoveInProgress(deliveries),
      );
    expect(sentence([{ status: "blocked" }, { status: "running" }])).toBe(
      "Waiting for a delivery to finish (1 of 1 in progress).",
    );
    expect(sentence([{ status: "blocked" }, { status: "stopped" }])).toBe(
      "Waiting for a delivery that needs you.",
    );
  });
});

describe("factoryDeliveriesInProgress", () => {
  it("counts the parent deliveries not ended or blocked, as the limit does", () => {
    expect(factoryDeliveriesInProgress(null)).toBeNull();
    expect(
      factoryDeliveriesInProgress([
        { status: "running" },
        { status: "done" },
        { status: "cancelled" },
        { status: "running", parentId: "parent" as FactoryDeliveryId },
        { status: "blocked" },
        { status: "stopped" },
        { status: "waiting" },
        { status: "pr_open" },
      ]),
    ).toBe(4);
  });
});

describe("factoryOwnersMoveInProgress", () => {
  it("is true for a counted delivery that waits on its owner", () => {
    expect(factoryOwnersMoveInProgress([{ status: "stopped" }])).toBe(true);
    expect(factoryOwnersMoveInProgress([{ status: "waiting" }])).toBe(true);
    expect(factoryOwnersMoveInProgress([{ status: "running" }, { status: "pr_open" }])).toBe(true);
  });

  it("is false while every delivery moves on by itself", () => {
    expect(factoryOwnersMoveInProgress(null)).toBe(false);
    expect(factoryOwnersMoveInProgress([])).toBe(false);
    expect(factoryOwnersMoveInProgress([{ status: "running" }, { status: "running" }])).toBe(false);
    expect(factoryOwnersMoveInProgress([{ status: "pr_open", proceeding: true }])).toBe(false);
  });

  it("leaves out a blocked delivery, which holds no place against the limit", () => {
    expect(factoryOwnersMoveInProgress([{ status: "blocked" }])).toBe(false);
    expect(factoryOwnersMoveInProgress([{ status: "blocked" }, { status: "running" }])).toBe(false);
  });

  it("leaves out done and cancelled deliveries", () => {
    expect(
      factoryOwnersMoveInProgress([
        { status: "done" },
        { status: "cancelled" },
        { status: "running" },
      ]),
    ).toBe(false);
  });
});

describe("factoryQueuedItems", () => {
  const page = (
    items: ReadonlyArray<string>,
    state: { waiting?: boolean; failed?: boolean } = {},
  ) => ({
    pages: { items, waiting: state.waiting ?? false, failed: state.failed ?? false },
  });

  it("is known empty only when every first page loaded whole with no item", () => {
    expect(factoryQueuedItems([page([]), page([])])).toEqual([]);
    expect(factoryQueuedItems([])).toEqual([]);
  });

  it("lists the queued items of every source", () => {
    expect(factoryQueuedItems([page(["a"]), page([]), page(["b"])])).toEqual(["a", "b"]);
  });

  it("is unknown while a page loads or after one failed", () => {
    expect(factoryQueuedItems(null)).toBeNull();
    expect(factoryQueuedItems([page([]), page([], { waiting: true })])).toBeNull();
    expect(factoryQueuedItems([page([]), page([], { failed: true })])).toBeNull();
  });
});
