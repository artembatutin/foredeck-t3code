import { ThreadId } from "@t3tools/contracts";
import type { WorkNativeStatus } from "@t3tools/contracts/fd/work-management";
import { expect, it } from "vite-plus/test";

import { workWaitingLine, workWaitingPanel } from "./waitingPanel.ts";

const threadId = ThreadId.make("thread-1");
type Link = NonNullable<Parameters<typeof workWaitingPanel>[0]["link"]>;
const link = (status: string, autoStarted = false): Link => ({
  threadId,
  snapshot: { key: "fd-1", title: "T", status: "todo", url: null, revision: "r1", autoStarted },
  run: { status, at: "2026-01-01T00:00:00.000Z" },
});
const ALL: ReadonlyArray<WorkNativeStatus> = ["todo", "in_progress", "done", "cancelled"];

it("offers what the waiting link's own prompts offer, and nothing a read-only item cannot do", () => {
  const panel = (
    signal: Parameters<typeof workWaitingPanel>[0]["signal"],
    waitingLink: Link | undefined,
    options: { writable?: boolean; statuses?: ReadonlyArray<WorkNativeStatus> } = {},
  ) =>
    workWaitingPanel({
      signal,
      link: waitingLink,
      item: { status: "in_progress" },
      writable: options.writable ?? true,
      statuses: options.statuses ?? ALL,
    });

  expect(panel(null, undefined)).toBeNull();
  expect(panel("working", link("completed"))).toBeNull();
  expect(panel("finished", undefined)).toBeNull();

  expect(panel("finished", link("completed"))).toEqual({
    kind: "finished",
    threadId,
    markDone: true,
    backToTodo: false,
    start: false,
    proposed: false,
    dismiss: false,
    held: null,
  });
  expect(panel("finished", link("completed"), { writable: false })?.markDone).toBe(false);
  expect(panel("finished", link("completed"), { statuses: ["todo"] })?.markDone).toBe(false);

  expect(panel("failed", link("failed", true))).toEqual({
    kind: "failed",
    threadId,
    markDone: false,
    backToTodo: true,
    start: false,
    proposed: false,
    dismiss: false,
    held: null,
  });
  expect(panel("failed", link("failed"))?.backToTodo).toBe(false);
  expect(panel("needs-input", link("completed"))?.threadId).toBe(threadId);

  expect(panel("unattended", undefined)).toEqual({
    kind: "unattended",
    threadId: null,
    markDone: false,
    backToTodo: true,
    start: false,
    proposed: false,
    dismiss: false,
    held: null,
  });
  expect(panel("unattended", undefined, { statuses: [] })?.backToTodo).toBe(false);
});

it("offers Start, not done, once a Scope or Plan run finished on a writable To do item", () => {
  const moded = (mode: "scope" | "plan" | "implement"): Link => ({
    ...link("completed"),
    snapshot: { ...link("completed").snapshot, mode },
  });
  const panel = (
    waitingLink: Link,
    options: { status?: "todo" | "in_progress"; writable?: boolean } = {},
  ) =>
    workWaitingPanel({
      signal: "finished",
      link: waitingLink,
      item: { status: options.status ?? "todo" },
      writable: options.writable ?? true,
      statuses: ALL,
    })!;

  for (const mode of ["scope", "plan"] as const) {
    const ready = panel(moded(mode));
    expect(ready).toMatchObject({ start: true, markDone: false, backToTodo: false });
    expect(workWaitingLine(ready)).toBe("The plan is ready. Review it, then start the work.");
  }
  expect(panel(moded("scope"), { writable: false }).start).toBe(false);
  expect(panel(moded("scope"), { status: "in_progress" }).start).toBe(false);

  const implement = panel(moded("implement"));
  expect(implement).toMatchObject({ start: false, markDone: true });
  expect(workWaitingLine(implement)).toBe(
    "The run finished. Review the result, then mark the item done.",
  );
});

it("offers Dismiss for a held result no open thread carries, and done only where it can be taken", () => {
  type Input = Parameters<typeof workWaitingPanel>[0];
  const at = "2026-11-28T10:00:00.000Z";
  const panel = (
    signal: Input["signal"],
    held: NonNullable<Input["item"]["held"]>,
    options: {
      status?: Input["item"]["status"];
      link?: Link;
      writable?: boolean;
      statuses?: ReadonlyArray<WorkNativeStatus>;
    } = {},
  ) =>
    workWaitingPanel({
      signal,
      link: options.link,
      item: { status: options.status ?? "todo", held },
      writable: options.writable ?? true,
      statuses: options.statuses ?? ALL,
    });
  const finished = { ended: "thread", outcome: "finished", at } as const;
  const cancelled = { ended: "delivery", outcome: "stopped", at } as const;

  expect(panel("finished", finished)).toEqual({
    kind: "finished",
    threadId: null,
    markDone: true,
    backToTodo: false,
    start: false,
    proposed: false,
    dismiss: true,
    held: "thread",
  });
  // SonarQube takes no done from here: the line offers Dismiss alone.
  expect(panel("finished", finished, { statuses: ["todo", "cancelled"] })).toMatchObject({
    markDone: false,
    dismiss: true,
  });
  expect(panel("finished", finished, { writable: false })).toMatchObject({
    markDone: false,
    dismiss: false,
  });
  const failedDelivery = { ended: "delivery", outcome: "failed", at } as const;
  expect(panel("failed", failedDelivery)).toMatchObject({
    markDone: false,
    backToTodo: false,
    dismiss: true,
    held: "delivery",
  });
  expect(panel("failed", failedDelivery, { status: "in_progress" })?.backToTodo).toBe(true);
  // A cancelled delivery's item is out of the queue: its Factory section says so, not this line.
  expect(panel("stopped", cancelled)).toBeNull();
  expect(panel("stopped", cancelled, { status: "in_progress" })).toBeNull();

  // An open thread that carries the wait keeps its own actions: dismissing would change nothing.
  expect(panel("finished", finished, { link: link("completed") })).toMatchObject({
    threadId,
    dismiss: false,
    held: null,
  });
  expect(panel("finished", finished, { status: "done" })).toBeNull();
  expect(panel("working", finished)).toBeNull();

  expect(
    workWaitingLine({
      kind: "failed",
      held: "delivery",
      markDone: false,
      start: false,
      proposed: false,
    }),
  ).toBe("The delivery failed. Deliver again, or dismiss the result.");
  // A held run has no thread left to open, and its line never names an action it lacks.
  expect(
    workWaitingLine({
      kind: "failed",
      held: "thread",
      markDone: false,
      start: false,
      proposed: false,
    }),
  ).toBe("The last run failed. Start again, or dismiss the result.");
  expect(
    workWaitingLine({
      kind: "finished",
      held: "thread",
      markDone: false,
      start: false,
      proposed: false,
    }),
  ).toBe("The run finished. Review the result, then dismiss it.");
  expect(
    workWaitingLine({ kind: "failed", held: null, markDone: false, start: false, proposed: false }),
  ).toBe("The last run failed. Open the thread to see why.");
});

it("reads Items proposed and opens the thread for a finished Break down run, with no done", () => {
  const at = "2026-11-28T10:00:00.000Z";
  const breakdown: Link = {
    ...link("completed"),
    snapshot: { ...link("completed").snapshot, mode: "breakdown" },
  };
  const panel = (
    signal: Parameters<typeof workWaitingPanel>[0]["signal"],
    waitingLink: Link | undefined,
    held?: NonNullable<Parameters<typeof workWaitingPanel>[0]["item"]["held"]>,
  ) =>
    workWaitingPanel({
      signal,
      link: waitingLink,
      item: { status: "todo", ...(held === undefined ? {} : { held }) },
      writable: true,
      statuses: ALL,
    })!;

  // The thread is still open.
  const open = panel("finished", breakdown);
  expect(open).toMatchObject({ threadId, proposed: true, markDone: false, start: false });
  expect(workWaitingLine(open)).toBe("Items proposed");

  // The thread settled: the held result still names it, and offers Dismiss, not done.
  const held = panel("finished", undefined, {
    ended: "proposal",
    outcome: "finished",
    at,
    threadId,
  });
  expect(held).toMatchObject({
    threadId,
    proposed: true,
    markDone: false,
    dismiss: true,
    held: "proposal",
  });
  expect(workWaitingLine(held)).toBe("Items proposed");

  // A Break down run that failed says so, and never offers done either.
  const failed = panel("failed", undefined, { ended: "proposal", outcome: "failed", at, threadId });
  expect(failed).toMatchObject({ proposed: false, markDone: false });
  expect(workWaitingLine(failed)).toBe("The last run failed. Start again, or dismiss the result.");
});
