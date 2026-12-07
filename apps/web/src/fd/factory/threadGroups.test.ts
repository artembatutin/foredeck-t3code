import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  factoryListUnderParent,
  factoryThreadGroups,
  indexFactoryThreadGroups,
} from "@t3tools/client-runtime/fd/factory";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { type FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { buildThreadActionItems } from "../../components/CommandPalette.logic";
import { filterSidebarV2VisibleThreads } from "../../components/Sidebar.logic";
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
    expect(ids(filterSidebarV2VisibleThreads(threads, null, underParent))).toEqual([
      ThreadId.make("author"),
      ThreadId.make("other"),
    ]);
  });

  it("keeps the reviewer top-level while the author's thread is not listed", () => {
    const threads = [thread("author", "2026-12-05T12:00:00.000Z"), thread("reviewer")];
    const underParent = factoryListUnderParent(new Set(), groupsOf(threads));
    expect(ids(filterSidebarV2VisibleThreads(threads, null, underParent))).toEqual([
      ThreadId.make("reviewer"),
    ]);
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
    const listed = filterSidebarV2VisibleThreads(
      threads,
      null,
      factoryListUnderParent(new Set(), groups),
    );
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
      delegatedUnderParent: new Set(),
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
