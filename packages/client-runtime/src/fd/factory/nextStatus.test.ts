import { describe, expect, it } from "@effect/vitest";
import type { FactoryDeliveryId, FactoryNextAttempt } from "@t3tools/contracts/fd/factory";
import type { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";

import {
  factoryDeliveriesInProgress,
  factoryNextStatusFromMainCheck,
  factoryNextStatusText,
  factoryOwnersMoveInProgress,
  factoryQueuedItemStatusText,
  factoryQueueHeldText,
  factoryQueueHoldingItem,
  factoryUpNextReason,
} from "./nextStatus.ts";
import { factoryLocalTime } from "./model.ts";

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

  it("names the source and, for a task file, its name and problem", () => {
    const sourceId = "6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4" as WorkSourceId;
    const ref = { sourceId, itemId: "fd-e00003" as WorkItemId };
    const holding = (item?: { files: ReadonlyArray<string>; problem: string }) =>
      after({
        type: "nothing_ready",
        incomplete: true,
        holding: {
          sourceId,
          source: "Tasks",
          ...(item === undefined ? {} : { item: { ref, key: "fd-e00003", ...item } }),
        },
      });
    expect(factoryNextStatusText(holding())).toBe(
      "Nothing starts: the Work source Tasks could not be read completely. Check it in Work.",
    );
    expect(
      factoryNextStatusText(holding({ files: ["fd-e00003.md"], problem: "conflict_markers" })),
    ).toBe(
      "Nothing starts: Work cannot read fd-e00003.md in Tasks (unresolved merge conflict markers). Fix it in Work.",
    );
    expect(
      factoryNextStatusText(holding({ files: ["a.md", "b.md"], problem: "duplicate_id" })),
    ).toBe("Nothing starts: a.md and b.md in Tasks have the same id. Give one of them a new id.");
    // A problem this client does not know, and a file an older source does not name.
    expect(factoryNextStatusText(holding({ files: [], problem: "newer_code" }))).toBe(
      "Nothing starts: Work cannot read fd-e00003 in Tasks. Fix it in Work.",
    );
    expect(factoryUpNextReason(holding({ files: ["x.md"], problem: "symlink" }), [])).toBe(
      "nothing starts: Work cannot read x.md in Tasks (a symbolic link). Fix it in Work.",
    );
    expect(factoryQueueHoldingItem(holding({ files: ["x.md"], problem: "symlink" }))).toEqual({
      ref,
      key: "fd-e00003",
      files: ["x.md"],
      problem: "symlink",
    });
    expect(factoryQueueHoldingItem(holding())).toBeNull();
    expect(factoryQueueHoldingItem(after({ type: "started" }))).toBeNull();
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

  it("says a usage limit holds its model's starts, and when it resets", () => {
    const limited = after({ type: "usage_limited", resetAt: "2026-12-12T15:30:00.000Z" });
    expect(factoryNextStatusText(limited, undefined, false, (iso) => `<${iso}>`)).toBe(
      "Waiting for the model's usage limit: nothing starts on it until it resets at <2026-12-12T15:30:00.000Z>.",
    );
  });

  it("says the last attempt failed, and when Factory tries again", () => {
    const failed = after({ type: "failed", retryAt: "2026-12-05T10:00:30.000Z" });
    expect(factoryNextStatusText(failed, undefined, false, (iso) => `<${iso}>`)).toBe(
      "The last automatic start failed. Factory tries again at <2026-12-05T10:00:30.000Z>.",
    );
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

describe("factoryUpNextReason", () => {
  type Delivery = NonNullable<Parameters<typeof factoryUpNextReason>[1]>[number];
  const delivery = (
    key: string,
    fields: Partial<Omit<Delivery, "itemRef" | "source">> = {},
  ): Delivery => ({
    status: "running",
    itemRef: { sourceId: "local" as WorkSourceId, itemId: key as WorkItemId },
    source: { key, title: key, status: "todo", statusName: null, assignee: null },
    ...fields,
  });
  const atLimit = after({ type: "at_limit", active: 1, limit: 1 });

  it("names the running delivery, not a blocked one beside it, at limit 1", () => {
    expect(
      factoryUpNextReason(atLimit, [
        delivery("fd-blocked", { status: "blocked", needsYou: "Verify failed." }),
        delivery("fd-running"),
      ]),
    ).toBe("starts when fd-running finishes");
  });

  it("asks for the merge when the counted delivery's pull request waits on the owner", () => {
    expect(
      factoryUpNextReason(atLimit, [
        delivery("fd-review", {
          status: "pr_open",
          proceeding: false,
          pullRequest: { number: 4, url: "https://example.test/pull/4" },
        }),
      ]),
    ).toBe("starts after you merge fd-review");
  });

  it("counts the deliveries when several hold a place", () => {
    expect(
      factoryUpNextReason(after({ type: "at_limit", active: 2, limit: 2 }), [
        delivery("fd-one"),
        delivery("fd-two", { status: "waiting" }),
        delivery("fd-blocked", { status: "blocked" }),
      ]),
    ).toBe("starts when one of 2 deliveries finishes");
  });

  it("says nothing of the limit once a place is free, or while deliveries load", () => {
    expect(factoryUpNextReason(atLimit, [delivery("fd-blocked", { status: "blocked" })])).toBe(
      null,
    );
    expect(factoryUpNextReason(atLimit, null)).toBeNull();
  });

  it("counts the deliveries blocked the same way when paused", () => {
    const blocked = (key: string) =>
      delivery(key, {
        status: "blocked",
        blockReason: "verify_failed",
        stage: { name: "verify", kind: "command" },
      });
    expect(
      factoryUpNextReason(after({ type: "paused", reason: "verify_failed", stage: "verify" }), [
        blocked("fd-a"),
        blocked("fd-b"),
        delivery("fd-running"),
      ]),
    ).toBe("on hold: 2 deliveries are blocked the same way at Verify");
  });

  it("waits for the main check on its commit", () => {
    expect(factoryUpNextReason(after({ type: "main_checking", commit: "abcdef1234567" }), [])).toBe(
      "starts when the main check on abcdef1 passes",
    );
    expect(factoryUpNextReason(after({ type: "main_checking", commit: null }), [])).toBe(
      "starts when the main check passes",
    );
  });

  it("says the last start failed and when Factory tries again", () => {
    const time = factoryLocalTime("2026-12-05T10:00:30.000Z");
    expect(
      factoryUpNextReason(after({ type: "failed", retryAt: "2026-12-05T10:00:30.000Z" }), []),
    ).toBe(`the last start failed; Factory tries again at ${time}`);
  });

  it("points at Work in lower case when a source could not be read whole", () => {
    expect(factoryUpNextReason(after({ type: "nothing_ready", incomplete: true }), [])).toBe(
      "a Work source could not be read completely, so nothing starts. Check the source in Work.",
    );
  });

  it("says nothing before an attempt, after a start, or when nothing is ready", () => {
    expect(factoryUpNextReason(null, [])).toBeNull();
    expect(factoryUpNextReason(after({ type: "started" }), [])).toBeNull();
    expect(factoryUpNextReason(after({ type: "nothing_ready", incomplete: false }), [])).toBeNull();
  });
});

describe("factoryQueueHeldText", () => {
  const running = { status: "running" as const };
  const held = (fields: Partial<Parameters<typeof factoryQueueHeldText>[0]>) =>
    factoryQueueHeldText({
      title: "Shop",
      start: "automatic",
      status: null,
      deliveries: [],
      ...fields,
    });

  it("says why and until when a usage limit holds the queue", () => {
    expect(
      factoryQueueHeldText(
        {
          title: "Shop",
          start: "automatic",
          status: after({ type: "usage_limited", resetAt: "2026-12-12T15:30:00.000Z" }),
          deliveries: [running],
        },
        undefined,
        () => "Sat 3:30 PM",
      ),
    ).toBe("Shop: the queue waits for its model's usage limit, which resets at Sat 3:30 PM.");
  });

  it("names the project and its limit when the limit holds the queue", () => {
    expect(
      held({ status: after({ type: "at_limit", active: 1, limit: 1 }), deliveries: [running] }),
    ).toBe("Shop: the queue waits because its limit of 1 delivery at once is reached.");
    expect(
      held({
        status: after({ type: "at_limit", active: 2, limit: 2 }),
        deliveries: [running, { status: "waiting" }, { status: "blocked" }],
      }),
    ).toBe("Shop: the queue waits because its limit of 2 deliveries at once is reached.");
  });

  it("says nothing of the limit once a place is free, or while deliveries load", () => {
    const atLimit = after({ type: "at_limit", active: 1, limit: 1 });
    expect(held({ status: atLimit, deliveries: [{ status: "blocked" }] })).toBeNull();
    expect(held({ status: atLimit, deliveries: null })).toBeNull();
  });

  it("names a start set to You", () => {
    expect(held({ start: "owner" })).toBe(
      "Shop: Start queued items waits for you to start each item.",
    );
  });

  it("names deliveries blocked the same way", () => {
    expect(
      held({ status: after({ type: "paused", reason: "verify_failed", stage: "verify" }) }),
    ).toBe("Shop: the queue is on hold because deliveries are blocked the same way at Verify.");
  });

  it("leaves a failed main check to its own notice and says nothing when the queue moves", () => {
    expect(held({ status: after({ type: "main_failing" }) })).toBeNull();
    expect(held({ status: after({ type: "started" }) })).toBeNull();
    expect(held({ status: null })).toBeNull();
  });
});

describe("an item whose own start failed", () => {
  const ref = (itemId: string) => ({
    sourceId: "local" as WorkSourceId,
    itemId: itemId as WorkItemId,
  });
  const skipped = (
    itemId: string,
    reason: "branch" | "task_folder" | "item_unreadable" | "parent_branch",
  ) => ({
    itemRef: ref(itemId),
    key: itemId,
    reason,
    failures: 1,
    retryAt: "2026-12-05T10:01:00.000Z",
  });
  const passedOver = (...notStarted: ReadonlyArray<ReturnType<typeof skipped>>) => ({
    ...after({ type: "nothing_ready", incomplete: false }),
    notStarted,
  });

  it("says why it did not start in its Factory section", () => {
    const status = passedOver(skipped("fd-a", "branch"));
    const item = { ref: ref("fd-a"), updatedAt: "2026-12-05T09:59:55.000Z" };
    expect(factoryQueuedItemStatusText(status, item, 0)).toBe(
      "Did not start: no branch name is free for it. Factory tries again later, or when the item changes.",
    );
    expect(factoryQueuedItemStatusText(passedOver(skipped("fd-a", "task_folder")), item, 0)).toBe(
      "Did not start: its task folder could not be made. Factory tries again later, or when the item changes.",
    );
    expect(factoryQueuedItemStatusText(passedOver(skipped("fd-a", "parent_branch")), item, 0)).toBe(
      "Did not start: its parent's branch could not be worked out. Factory tries again later, or when the item changes.",
    );
    // Another queued item, and this one once it changed, say nothing of it.
    expect(factoryQueuedItemStatusText(status, { ...item, ref: ref("fd-b") }, 0)).toBeNull();
    expect(
      factoryQueuedItemStatusText(status, { ...item, updatedAt: "2026-12-05T10:00:05.000Z" }, 0),
    ).toBeNull();
  });

  it("names it on the Up next line when nothing else holds the queue", () => {
    expect(factoryUpNextReason(passedOver(skipped("fd-a", "item_unreadable")), [])).toBe(
      "fd-a did not start: Work could not read it",
    );
    expect(factoryUpNextReason(passedOver(skipped("fd-a", "parent_branch")), [])).toBe(
      "fd-a did not start: its parent's branch could not be worked out",
    );
    expect(
      factoryUpNextReason(passedOver(skipped("fd-a", "branch"), skipped("fd-b", "branch")), []),
    ).toBe("2 items did not start; Factory tries them again later");
    expect(
      factoryUpNextReason(
        { ...after({ type: "main_failing" }), notStarted: [skipped("fd-a", "branch")] },
        [],
      ),
    ).toBe("on hold because the last main check failed");
  });
});
