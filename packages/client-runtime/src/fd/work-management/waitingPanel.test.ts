import { ThreadId } from "@t3tools/contracts";
import type { WorkNativeStatus } from "@t3tools/contracts/fd/work-management";
import { expect, it } from "vite-plus/test";

import { workWaitingPanel } from "./waitingPanel.ts";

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
  });
  expect(panel("finished", link("completed"), { writable: false })?.markDone).toBe(false);
  expect(panel("finished", link("completed"), { statuses: ["todo"] })?.markDone).toBe(false);

  expect(panel("failed", link("failed", true))).toEqual({
    kind: "failed",
    threadId,
    markDone: false,
    backToTodo: true,
  });
  expect(panel("failed", link("failed"))?.backToTodo).toBe(false);
  expect(panel("needs-input", link("completed"))?.threadId).toBe(threadId);

  expect(panel("unattended", undefined)).toEqual({
    kind: "unattended",
    threadId: null,
    markDone: false,
    backToTodo: true,
  });
  expect(panel("unattended", undefined, { statuses: [] })?.backToTodo).toBe(false);
});
