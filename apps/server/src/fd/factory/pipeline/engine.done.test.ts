import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { advance } from "./engine.ts";
import { queuedDeliveryState } from "./state.ts";
import type {
  FactoryAdvance,
  FactoryDeliveryKind,
  FactoryDeliveryState,
  FactoryDoneReport,
  FactoryEvent,
} from "./state.ts";

const author = ThreadId.make("thread-author");
const authorRun = RunId.make("run-author");
const baseline = "b".repeat(40);
const report: FactoryDoneReport = {
  summary: "Already on main.",
  commits: ["c".repeat(12)],
  files: ["src/a.ts"],
  tests: ["src/a.test.ts"],
};
const reported: FactoryEvent = {
  type: "done.reported",
  threadId: author,
  runId: authorRun,
  report,
};

const run = (delivery: FactoryDeliveryState, ...events: FactoryEvent[]): FactoryAdvance =>
  events.reduce<FactoryAdvance>((last, event) => advance(last.delivery, event), {
    delivery,
    effects: [],
  });

/** A delivery of `kind` whose author's first run is going. */
const authoring = (kind: FactoryDeliveryKind) =>
  run(
    queuedDeliveryState({ kind, branch: "fd/item-7", baseRef: "main" }),
    { type: "start", ...(kind === "child" ? { baseline } : {}) },
    {
      type: "thread.launched",
      effectId: 1,
      threadId: author,
      runId: authorRun,
      worktreePath: "/worktrees/item-7",
      baseline,
    },
  ).delivery;

describe("an author's already-done report", () => {
  it("stands for a single item's author run", () => {
    const delivery = authoring("single");
    expect(delivery.awaiting).toEqual({ type: "run", threadId: author, runId: authorRun });
    expect(run(delivery, reported).delivery.doneClaim).toEqual({
      threadId: author,
      runId: authorRun,
      report,
    });
  });

  it("is never taken from a planned parent's child, nor from a run the delivery does not await", () => {
    const child = authoring("child");
    expect(child.awaiting).toEqual({ type: "run", threadId: author, runId: authorRun });
    expect(run(child, reported).delivery).toBe(child);

    const single = authoring("single");
    const other = { ...reported, runId: RunId.make("run-other") };
    expect(run(single, other).delivery).toBe(single);
  });
});
