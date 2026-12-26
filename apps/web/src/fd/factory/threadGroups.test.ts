import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  factoryListUnderParent,
  factoryThreadGroups,
  factoryThreadGroupShownCount,
  indexFactoryThreadGroups,
  scheduledRunGroups,
  scheduledRunOf,
} from "@t3tools/client-runtime/fd/factory";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { buildThreadActionItems } from "../../components/CommandPalette.logic";
import { makeThreadFixture } from "../../test-fixtures";
import { factorySearchableThreads, factorySidebarGroups } from "./threadGroups";

const ENV = EnvironmentId.make("environment-test");
const PROJECT = ProjectId.make("project-test");

const delivery: FactoryDelivery = {
  deliveryId: FactoryDeliveryId.make("d1"),
  projectId: PROJECT,
  itemRef: {
    sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
    itemId: WorkItemId.make("fd-1"),
  },
  childIds: [],
  status: "running",
  rounds: { fix: 0, review: 0 },
  threads: { author: ThreadId.make("author"), reviewer: ThreadId.make("reviewer") },
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-12-05T09:00:00.000Z",
  updatedAt: "2026-12-05T09:00:00.000Z",
};

const thread = (id: string, archivedAt: string | null = null) =>
  makeThreadFixture({ environmentId: ENV, projectId: PROJECT, id: ThreadId.make(id), archivedAt });

/** The groups the sidebar reads, from the threads it knows of, as the groups atom builds them. */
const groupsOf = (threads: ReadonlyArray<ReturnType<typeof thread>>) =>
  indexFactoryThreadGroups(
    factoryThreadGroups(ENV, [delivery], (threadId) => {
      const known = threads.find((candidate) => candidate.id === threadId);
      return known === undefined
        ? undefined
        : { listed: known.archivedAt === null, waitsOnOwner: false };
    }),
  );

const ids = (threads: ReadonlyArray<{ readonly id: ThreadId }>) =>
  threads.map((listed) => listed.id);

describe("the sidebar's Factory thread groups", () => {
  it("leaves a delivery's reviewer out of the top level, under its author", () => {
    const threads = [thread("author"), thread("reviewer"), thread("other")];
    const underParent = factoryListUnderParent(new Set(), groupsOf(threads));
    expect(
      ids(filterVisibleThreadListThreads(threads, { delegatedUnderParent: underParent })),
    ).toEqual([ThreadId.make("author"), ThreadId.make("other")]);
  });

  it("keeps the reviewer top-level while the author's thread is not listed", () => {
    const threads = [thread("author", "2026-12-05T12:00:00.000Z"), thread("reviewer")];
    const underParent = factoryListUnderParent(new Set(), groupsOf(threads));
    expect(
      ids(filterVisibleThreadListThreads(threads, { delegatedUnderParent: underParent })),
    ).toEqual([ThreadId.make("reviewer")]);
  });

  it("opens the author row for an open reviewer and lays the author row out as one", () => {
    const groups = factorySidebarGroups(groupsOf([thread("author"), thread("reviewer")]));
    const key = (id: string) => scopedThreadKey(scopeThreadRef(ENV, ThreadId.make(id)));
    expect(groups.rowKeyOf(key("reviewer"))).toBe(key("author"));
    expect(groups.rowKeyOf(key("other"))).toBe(key("other"));
    expect([...groups.authorRowKeys]).toEqual([key("author")]);
  });

  it("still finds the reviewer in search", () => {
    const threads = [thread("author"), thread("reviewer")];
    const groups = groupsOf(threads);
    const listed = filterVisibleThreadListThreads(threads, {
      delegatedUnderParent: factoryListUnderParent(new Set(), groups),
    });
    const grouped = new Set(groups.authorOf.keys());
    expect(ids(factorySearchableThreads(listed, threads, grouped, () => true))).toEqual([
      ThreadId.make("author"),
      ThreadId.make("reviewer"),
    ]);
    expect(ids(factorySearchableThreads(listed, threads, grouped, () => false))).toEqual([
      ThreadId.make("author"),
    ]);
  });

  it("still lists the reviewer in the command palette, which reads only threads under a parent", () => {
    const threads = [thread("author"), thread("reviewer")];
    expect(
      groupsOf(threads).authorOf.has(
        threadKey({ environmentId: ENV, threadId: ThreadId.make("reviewer") }),
      ),
    ).toBe(true);
    const items = buildThreadActionItems({
      threads,
      projectByKey: new Map(),
      icon: null,
      runThread: async () => undefined,
    });
    expect(items.map((item) => item.value).toSorted()).toEqual([
      "thread:environment-test:author",
      "thread:environment-test:reviewer",
    ]);
  });
});

describe("the sidebar's stacks of a scheduled task's runs", () => {
  const TASK = ScheduledTaskId.make("release-loop");
  const DAY_START = DateTime.makeUnsafe("2026-12-14T00:00:00.000Z");
  const ROOT_LINEAGE = { parentThreadId: null, relationshipToParent: null } as const;
  /** A run started `minute` minutes into the day, by `TASK` unless told otherwise. */
  const run = (id: string, minute: number, waits = false) => ({
    id: ThreadId.make(id),
    projectId: PROJECT,
    scheduledTaskId: TASK,
    lineage: { ...ROOT_LINEAGE, rootThreadId: ThreadId.make(id) },
    createdAt: DateTime.add(DAY_START, { minutes: minute }),
    status: "completed" as const,
    pendingRuntimeRequest: waits
      ? {
          id: RuntimeRequestId.make(`approval-${id}`),
          kind: "permission" as const,
          createdAt: DateTime.add(DAY_START, { minutes: minute }),
        }
      : null,
    settledOverride: null,
  });
  const groupsOfRuns = (runs: ReadonlyArray<ReturnType<typeof run>>) =>
    indexFactoryThreadGroups(
      scheduledRunGroups(
        ENV,
        runs.flatMap((shell) => scheduledRunOf(shell) ?? []),
        new Set(),
      ),
    );
  const key = (id: string) => threadKey({ environmentId: ENV, threadId: ThreadId.make(id) });

  it("lists three runs of one task as one row counting 3, beside the other thread", () => {
    const threads = [thread("run-1"), thread("run-2"), thread("run-3"), thread("other")];
    const groups = groupsOfRuns([run("run-1", 1), run("run-2", 2), run("run-3", 3)]);
    const rows = filterVisibleThreadListThreads(threads, {
      delegatedUnderParent: factoryListUnderParent(new Set(), groups),
    });
    expect(ids(rows)).toEqual([ThreadId.make("run-3"), ThreadId.make("other")]);
    const stack = groups.byAuthor.get(key("run-3"));
    expect(stack?.kind).toBe("scheduledTask");
    expect(factoryThreadGroupShownCount(stack!)).toBe(3);
    // The older runs under it, newest first.
    expect(stack!.threads.map((grouped) => grouped.threadId)).toEqual([
      ThreadId.make("run-2"),
      ThreadId.make("run-1"),
    ]);
  });

  it("keeps a run waiting on approval on its own row, out of the count", () => {
    const threads = [thread("run-1"), thread("run-2"), thread("run-3"), thread("other")];
    const groups = groupsOfRuns([run("run-1", 1), run("run-2", 2, true), run("run-3", 3)]);
    const rows = filterVisibleThreadListThreads(threads, {
      delegatedUnderParent: factoryListUnderParent(new Set(), groups),
    });
    expect(ids(rows)).toEqual([
      ThreadId.make("run-2"),
      ThreadId.make("run-3"),
      ThreadId.make("other"),
    ]);
    expect(factoryThreadGroupShownCount(groups.byAuthor.get(key("run-3"))!)).toBe(3 - 1);
  });

  it("stacks nothing for a single run or threads no scheduled task started", () => {
    const groups = groupsOfRuns([run("run-1", 1)]);
    expect(groups.byAuthor.size).toBe(0);
    expect(scheduledRunOf({ ...run("plain", 1), scheduledTaskId: undefined })).toBeNull();
  });
});
