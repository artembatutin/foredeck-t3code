import { factoryThreadGroups, indexFactoryThreadGroups } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { factoryListedThreads } from "./threadList";

const ENV = EnvironmentId.make("env-1");

const delivery = (overrides: Partial<FactoryDelivery> = {}): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make("d1"),
  projectId: ProjectId.make("p1"),
  itemRef: {
    sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
    itemId: WorkItemId.make("fd-1"),
  },
  childIds: [],
  status: "done",
  rounds: { fix: 0, review: 0 },
  threads: { author: ThreadId.make("author"), reviewer: ThreadId.make("reviewer") },
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-12-05T09:00:00.000Z",
  updatedAt: "2026-12-05T09:00:00.000Z",
  ...overrides,
});

const threads = ["author", "reviewer", "other"].map((id) => ({
  environmentId: ENV,
  id: ThreadId.make(id),
}));

const groupsOf = (
  deliveries: ReadonlyArray<FactoryDelivery>,
  archived: ReadonlyArray<string> = [],
) =>
  indexFactoryThreadGroups(
    factoryThreadGroups(ENV, deliveries, (threadId) => ({
      listed: !archived.includes(threadId),
      waitsOnOwner: false,
    })),
  );

const ids = (listed: ReadonlyArray<{ readonly id: ThreadId }>) => listed.map(({ id }) => id);

describe("factoryListedThreads", () => {
  it("leaves an ended delivery's reviewer out of the list, under its author row", () => {
    expect(ids(factoryListedThreads(threads, groupsOf([delivery()]), ""))).toEqual([
      ThreadId.make("author"),
      ThreadId.make("other"),
    ]);
  });

  it("lists every thread while searching", () => {
    expect(ids(factoryListedThreads(threads, groupsOf([delivery()]), "rev"))).toEqual(ids(threads));
  });

  it("keeps the reviewer listed while the author's thread is not, or for a parent delivery", () => {
    expect(ids(factoryListedThreads(threads, groupsOf([delivery()], ["author"]), ""))).toEqual(
      ids(threads),
    );
    const parent = delivery({ childIds: [FactoryDeliveryId.make("d2")] });
    expect(ids(factoryListedThreads(threads, groupsOf([parent]), ""))).toEqual(ids(threads));
  });
});
