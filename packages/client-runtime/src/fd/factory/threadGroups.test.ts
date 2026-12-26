import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryDelivery,
  FactoryDeliveryId,
  type FactoryReviewSummary,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";

import { threadKey } from "../../state/entities.ts";
import {
  factoryEndedDeliveryIds,
  type FactoryGroupedThreadLabel,
  factoryGroupedThreadLabel,
  type FactoryGroupThreadState,
  factoryLaunchDeliveryId,
  factoryListUnderParent,
  factoryThreadGroupCount,
  factoryThreadGroupDisclosure,
  factoryThreadGroups,
  factoryTopLevelThreads,
  indexFactoryThreadGroups,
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
      indexFactoryThreadGroups(groups),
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

describe("indexFactoryThreadGroups", () => {
  it("keeps each grouped thread's label for where it is listed on its own", () => {
    const groups = factoryThreadGroups(ENV, [firstReview], listed("author", "reviewer-1"));
    const { labelOf } = indexFactoryThreadGroups(groups);
    expect(labelOf.get(threadKey({ environmentId: ENV, threadId: id("reviewer-1") }))).toEqual(
      groups[0]?.threads[0]?.label,
    );
    expect(labelOf.has(threadKey({ environmentId: ENV, threadId: id("author") }))).toBe(false);
  });
});

describe("factoryThreadGroupDisclosure", () => {
  const [group] = factoryThreadGroups(ENV, [firstReview], listed("author", "reviewer-1"));
  const open = (threadId: string, environmentId = ENV) => ({
    environmentId,
    threadId: id(threadId),
  });

  it("is closed until the owner opens it", () => {
    expect(factoryThreadGroupDisclosure(group!, false, null)).toEqual({ open: false, held: false });
    expect(factoryThreadGroupDisclosure(group!, true, null)).toEqual({ open: true, held: false });
  });

  it("is held open while one of its threads is the open thread", () => {
    expect(factoryThreadGroupDisclosure(group!, false, open("reviewer-1"))).toEqual({
      open: true,
      held: true,
    });
    // The author's own thread, or a thread of that id elsewhere, holds nothing open.
    expect(factoryThreadGroupDisclosure(group!, false, open("author"))).toEqual({
      open: false,
      held: false,
    });
    expect(
      factoryThreadGroupDisclosure(group!, false, open("reviewer-1", EnvironmentId.make("env-2"))),
    ).toEqual({ open: false, held: false });
  });

  it("is held open while one of its threads waits on the owner", () => {
    const [waiting] = factoryThreadGroups(ENV, [firstReview], (threadId) => ({
      listed: true,
      waitsOnOwner: threadId === "reviewer-1",
    }));
    expect(factoryThreadGroupDisclosure(waiting!, false, null)).toEqual({ open: true, held: true });
  });
});

describe("factoryLaunchDeliveryId", () => {
  it("reads the delivery from the id its launch gave the thread", () => {
    expect(factoryLaunchDeliveryId(id("factory-thread:2d7653f0-3571:10"))).toBe("2d7653f0-3571");
    expect(factoryLaunchDeliveryId(id("factory-thread:d1"))).toBeNull();
    expect(factoryLaunchDeliveryId(id("thread-1"))).toBeNull();
  });
});

describe("factoryEndedDeliveryIds", () => {
  const d = FactoryDeliveryId.make;
  it("names the ended deliveries the list holds threads of, newest first, up to the cap", () => {
    const launched = [
      { deliveryId: d("resumed"), createdAt: 1, settled: true },
      { deliveryId: d("active"), createdAt: 9, settled: false },
      { deliveryId: d("new"), createdAt: 5, settled: true },
      { deliveryId: d("old"), createdAt: 3, settled: true },
      // A delivery's newest thread, such as a reviewer after a resume, dates it.
      { deliveryId: d("resumed"), createdAt: 4, settled: true },
    ];
    expect(factoryEndedDeliveryIds(launched, new Set([d("active")]), 10)).toEqual([
      d("new"),
      d("resumed"),
      d("old"),
    ]);
    expect(factoryEndedDeliveryIds(launched, new Set([d("active")]), 2)).toEqual([
      d("new"),
      d("resumed"),
    ]);
  });

  it("takes a delivery with a thread outside Settled ahead of newer settled ones", () => {
    const settled = Array.from({ length: 20 }, (_, index) => ({
      deliveryId: d(`settled-${index}`),
      createdAt: 100 + index,
      settled: true,
    }));
    const launched = [
      // The author is settled; its review thread is not.
      { deliveryId: d("cancelled"), createdAt: 1, settled: true },
      { deliveryId: d("cancelled"), createdAt: 2, settled: false },
      { deliveryId: d("older"), createdAt: 0, settled: false },
      ...settled,
    ];
    const ids = factoryEndedDeliveryIds(launched, new Set(), 20);
    expect(ids).toHaveLength(20);
    expect(ids.slice(0, 3)).toEqual([d("cancelled"), d("older"), d("settled-19")]);
    expect(ids).not.toContain(d("settled-0"));
  });
});

describe("factoryListUnderParent", () => {
  it("adds the grouped threads to those already under a parent", () => {
    const groups = {
      byAuthor: new Map(),
      authorOf: new Map([["env\u0000reviewer", "env\u0000author"]]),
      labelOf: new Map(),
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
    ).toBe("Code review 1: approved · 1111111");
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
      "Security 3: 2 blocking findings · 2222222",
    );
    expect(blocked([finding(true)])).toBe("Security 3: 1 blocking finding · 2222222");
    expect(blocked([])).toBe("Security 3: blocking · 2222222");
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
    ).toBe("Code review 1: replaced by a later review · 1111111");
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

  it("says how each review ended before the commit it reviewed", () => {
    const endings: ReadonlyArray<FactoryGroupedThreadLabel> = [
      {
        kind: "review",
        reviewer: null,
        number: 1,
        commit: "1111111",
        ending: "approved",
        blockingFindings: null,
      },
      {
        kind: "review",
        reviewer: "Security",
        number: 2,
        commit: "1111111",
        ending: "blocking",
        blockingFindings: 3,
      },
      {
        kind: "review",
        reviewer: "Security",
        number: 2,
        commit: "1111111",
        ending: "blocking",
        blockingFindings: null,
      },
      {
        kind: "review",
        reviewer: null,
        number: 1,
        commit: "1111111",
        ending: "replaced",
        blockingFindings: null,
      },
    ];
    expect(endings.map((ending) => factoryGroupedThreadLabel(ending))).toEqual([
      "Code review 1: approved · 1111111",
      "Security 2: 3 blocking findings · 1111111",
      "Security 2: blocking · 1111111",
      "Code review 1: replaced by a later review · 1111111",
    ]);
  });

  it("counts the threads under an author", () => {
    expect(factoryThreadGroupCount(1)).toBe("1 thread");
    expect(factoryThreadGroupCount(3)).toBe("3 threads");
  });
});
