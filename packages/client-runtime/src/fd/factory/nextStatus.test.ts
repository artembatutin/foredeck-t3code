import { describe, expect, it } from "@effect/vitest";
import type { FactoryDeliveryId, FactoryNextAttempt } from "@t3tools/contracts/fd/factory";

import {
  factoryDeliveriesInProgress,
  factoryNextStatusFromMainCheck,
  factoryNextStatusText,
  factoryQueuedItemStatusText,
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
      "Waiting for a delivery to finish (3 of 2 in progress).",
    );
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
      "Scheduled deliveries are on hold because the last main check failed.",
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
      "Scheduled deliveries are on hold because the last main check failed.",
    );
    expect(
      factoryQueuedItemStatusText(after({ type: "main_failing" }), { updatedAt: null }, 0),
    ).toBe("Scheduled deliveries are on hold because the last main check failed.");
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
});

describe("factoryDeliveriesInProgress", () => {
  it("counts the parent deliveries that have not ended, as the limit does", () => {
    expect(factoryDeliveriesInProgress(null)).toBeNull();
    expect(
      factoryDeliveriesInProgress([
        { status: "running" },
        { status: "done" },
        { status: "cancelled" },
        { status: "blocked", parentId: "parent" as FactoryDeliveryId },
        { status: "blocked" },
      ]),
    ).toBe(2);
  });
});
