import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  type FactoryDelivery,
  FactoryDeliveryId,
  type FactoryReviewSummary,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";

import { threadKey } from "../../state/entities.ts";
import {
  factoryGroupedThreadLabel,
  type FactoryGroupThreadState,
  factoryListUnderParent,
  factoryThreadGroupCount,
  factoryThreadGroups,
  factoryTopLevelThreads,
} from "./threadGroups.ts";

const ENV = EnvironmentId.make("env-1");
const SHA_1 = "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SHA_2 = "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const delivery = (overrides: Partial<FactoryDelivery>): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make("d1"),
  projectId: ProjectId.make("p1"),
  itemRef: {
    sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
    itemId: WorkItemId.make("fd-1"),
  },
  childIds: [],
  status: "running",
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-12-05T09:00:00.000Z",
  updatedAt: "2026-12-05T09:00:00.000Z",
  ...overrides,
});

type Run = FactoryDelivery["stageRuns"][number];
const run = (stage: Run["stage"], threadId: string, overrides: Partial<Run> = {}): Run => ({
  stage,
  attempt: 1,
  outcome: "passed",
  threadId: ThreadId.make(threadId),
  startedAt: "2026-12-05T10:00:00.000Z",
  ...overrides,
});

const review = (overrides: Partial<FactoryReviewSummary>): FactoryReviewSummary => ({
  headSha: SHA_1,
  verdict: "pass",
  blocking: false,
  findings: { high: 0, medium: 0, low: 0 },
  reviewedAt: "2026-12-05T10:30:00.000Z",
  ...overrides,
});

const id = ThreadId.make;
const listed = (...ids: ReadonlyArray<string>) => {
  const states = new Map<string, FactoryGroupThreadState>(
    ids.map((threadId) => [threadId, { listed: true, waitsOnOwner: false }]),
  );
  return (threadId: ThreadId) => states.get(threadId);
};
const threadIds = (groups: ReturnType<typeof factoryThreadGroups>) =>
  groups.map((group) => ({
    author: group.authorThreadId,
    threads: group.threads.map((thread) => thread.threadId),
  }));

const firstReview = delivery({
  threads: { author: id("author"), reviewer: id("reviewer-1") },
  stageRuns: [
    run("author", "author"),
    run("verify", "author"),
    run("review", "reviewer-1", { reviewNumber: 1 }),
  ],
  reviews: [review({ number: 1 })],
});

describe("factoryThreadGroups", () => {
  it("puts a first review's thread under the author's thread", () => {
    expect(
      threadIds(factoryThreadGroups(ENV, [firstReview], listed("author", "reviewer-1"))),
    ).toEqual([{ author: id("author"), threads: [id("reviewer-1")] }]);
  });

  it("puts each project reviewer's thread under the author's thread", () => {
    const twoReviewers = delivery({
      threads: { author: id("author"), reviewer: id("security") },
      stageRuns: [
        run("author", "author"),
        run("review", "reviewer-1", { reviewNumber: 1 }),
        run("review", "security", { attempt: 2, reviewNumber: 2 }),
      ],
      reviews: [
        review({ number: 1 }),
        review({ number: 2, reviewer: { id: "security" as never, name: "Security" } }),
      ],
    });
    const [group] = factoryThreadGroups(
      ENV,
      [twoReviewers],
      listed("author", "reviewer-1", "security"),
    );
    expect(group?.threads.map((thread) => thread.threadId)).toEqual([
      id("reviewer-1"),
      id("security"),
    ]);
  });

  it("keeps a reviewer a resume replaced under the author beside its replacement", () => {
    const resumed = delivery({
      threads: { author: id("author"), reviewer: id("reviewer-2") },
      stageRuns: [
        run("review", "reviewer-1", { reviewNumber: 1 }),
        run("review", "reviewer-2", { attempt: 2, outcome: null }),
      ],
      reviews: [review({ number: 1, blocking: true, verdict: "changes-required" })],
    });
    const [group] = factoryThreadGroups(
      ENV,
      [resumed],
      listed("author", "reviewer-1", "reviewer-2"),
    );
    expect(group?.threads).toEqual([
      expect.objectContaining({ threadId: id("reviewer-1") }),
      {
        threadId: id("reviewer-2"),
        label: { kind: "attempt", stage: "review", attempt: 2, running: true },
        waitsOnOwner: false,
      },
    ]);
  });

  it("leaves every thread top-level while the author's thread is not listed", () => {
    const archivedAuthor = (threadId: ThreadId) =>
      threadId === "author"
        ? { listed: false, waitsOnOwner: false }
        : { listed: true, waitsOnOwner: false };
    expect(factoryThreadGroups(ENV, [firstReview], archivedAuthor)).toEqual([]);
    expect(factoryThreadGroups(ENV, [firstReview], listed("reviewer-1"))).toEqual([]);
  });

  it("leaves a thread no role or known stage attempt names top-level", () => {
    const groups = factoryThreadGroups(
      ENV,
      [delivery({ ...firstReview, threads: { ...firstReview.threads, planner: id("old") } })],
      listed("author", "reviewer-1", "old"),
    );
    expect(threadIds(groups)).toEqual([{ author: id("author"), threads: [id("reviewer-1")] }]);
    const top = factoryTopLevelThreads(
      ["author", "reviewer-1", "old"].map((threadId) => ({ environmentId: ENV, id: id(threadId) })),
      // Same groups, indexed as the atom does.
      {
        byAuthor: new Map([
          [threadKey({ environmentId: ENV, threadId: id("author") }), groups[0]!],
        ]),
        authorOf: new Map([
          [
            threadKey({ environmentId: ENV, threadId: id("reviewer-1") }),
            threadKey({ environmentId: ENV, threadId: id("author") }),
          ],
        ]),
      },
    );
    expect(top.map((thread) => thread.id)).toEqual([id("author"), id("old")]);
  });

  it("leaves a parent delivery and its children alone", () => {
    const parent = delivery({ ...firstReview, childIds: [FactoryDeliveryId.make("d2")] });
    const child = delivery({ ...firstReview, parentId: FactoryDeliveryId.make("d0") });
    expect(factoryThreadGroups(ENV, [parent, child], listed("author", "reviewer-1"))).toEqual([]);
  });

  it("leaves out a named thread that is not listed and says which wait on the owner", () => {
    const states = (threadId: ThreadId) =>
      threadId === "reviewer-1" ? { listed: true, waitsOnOwner: true } : undefined;
    expect(factoryThreadGroups(ENV, [firstReview], states)).toEqual([]);
    const [group] = factoryThreadGroups(ENV, [firstReview], (threadId) =>
      threadId === "author" ? { listed: true, waitsOnOwner: false } : states(threadId),
    );
    expect(group?.threads[0]?.waitsOnOwner).toBe(true);
  });
});

describe("factoryListUnderParent", () => {
  it("adds the grouped threads to those already under a parent", () => {
    const groups = {
      byAuthor: new Map(),
      authorOf: new Map([["env\u0000reviewer", "env\u0000author"]]),
    };
    expect([...factoryListUnderParent(new Set(["env\u0000subagent"]), groups)]).toEqual([
      "env\u0000subagent",
      "env\u0000reviewer",
    ]);
  });
});

describe("factoryGroupedThreadLabel", () => {
  const label = (overrides: Partial<FactoryDelivery>, threadId = "reviewer-1") =>
    factoryThreadGroups(
      ENV,
      [delivery({ threads: { author: id("author") }, ...overrides })],
      listed("author", threadId),
    )[0]?.threads[0]?.label;
  const word = (overrides: Partial<FactoryDelivery>, threadId?: string) =>
    factoryGroupedThreadLabel(label(overrides, threadId)!);

  it("says the built-in review approved a commit", () => {
    expect(
      word({
        stageRuns: [run("review", "reviewer-1", { reviewNumber: 1 })],
        reviews: [review({ number: 1 })],
      }),
    ).toBe("Code review, review 1 of 1111111: approved");
  });

  it("names the project reviewer and counts its blocking findings", () => {
    const finding = (blocking: boolean) => ({
      id: "f" as never,
      severity: "high" as const,
      required: true,
      blocking,
      file: "a.ts" as never,
      line: null,
      detail: "x" as never,
    });
    const details = (findings: ReadonlyArray<ReturnType<typeof finding>>) => ({
      findings,
      criteria: [],
      missingEvidence: [],
      omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
    });
    const security = { id: "security" as never, name: "Security" as never };
    const blocked = (findings: ReadonlyArray<ReturnType<typeof finding>>) =>
      word({
        stageRuns: [run("review", "reviewer-1", { reviewNumber: 3 })],
        reviews: [
          review({
            number: 3,
            headSha: SHA_2,
            blocking: true,
            verdict: "changes-required",
            reviewer: security,
            details: details(findings),
          }),
        ],
      });
    expect(blocked([finding(true), finding(true), finding(false)])).toBe(
      "Security, review 3 of 2222222: 2 blocking findings",
    );
    expect(blocked([finding(true)])).toBe("Security, review 3 of 2222222: 1 blocking finding");
    expect(blocked([])).toBe("Security, review 3 of 2222222: blocking");
  });

  it("says a review a later one by the same reviewer replaced", () => {
    expect(
      word({
        stageRuns: [
          run("review", "reviewer-1", { reviewNumber: 1 }),
          run("review", "reviewer-2", { attempt: 2, reviewNumber: 2 }),
        ],
        reviews: [
          review({ number: 1, blocking: true, verdict: "changes-required" }),
          review({ number: 2, headSha: SHA_2, reviewedAt: "2026-12-05T11:00:00.000Z" }),
        ],
      }),
    ).toBe("Code review, review 1 of 1111111: replaced by a later review");
  });

  it("says the stage and attempt of an attempt with no review", () => {
    expect(word({ stageRuns: [run("review", "reviewer-1", { attempt: 2, outcome: null })] })).toBe(
      "Review, attempt 2: still running",
    );
    expect(
      word({ stageRuns: [run("author", "old-author", { outcome: "cancelled" })] }, "old-author"),
    ).toBe("Author, attempt 1");
    expect(word({ threads: { author: id("author"), reviewer: id("reviewer-1") } })).toBe(
      "Reviewer",
    );
  });

  it("counts the threads under an author", () => {
    expect(factoryThreadGroupCount(1)).toBe("1 thread");
    expect(factoryThreadGroupCount(3)).toBe("3 threads");
  });
});
