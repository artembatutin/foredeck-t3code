import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  type WorkProposal,
  WorkProposalEntryId,
  WorkProposalId,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as WorkMigrations from "./WorkMigrations.ts";
import * as WorkProposalStore from "./WorkProposalStore.ts";

const persistence = WorkProposalStore.layer.pipe(
  Layer.provide(WorkMigrations.layer),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const threadId = ThreadId.make("thread-plan");
const sourceId = WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");
const first = WorkProposalEntryId.make("entry-1");
const second = WorkProposalEntryId.make("entry-2");

const proposal: WorkProposal = {
  id: WorkProposalId.make("proposal-1"),
  threadId,
  projectId: ProjectId.make("project-alpha"),
  sourceId,
  parent: WorkItemId.make("PROJ-1"),
  note: "Two tickets for the epic.",
  revision: 0,
  state: "open",
  entries: [
    {
      id: first,
      title: "Export CSV",
      body: "Users export a report as CSV.",
      type: "Story",
      labels: ["export"],
      priority: "high",
      after: [],
      selected: true,
      outcome: {
        type: "created",
        ref: { sourceId, itemId: WorkItemId.make("PROJ-2") },
        key: "PROJ-2",
        url: "https://acme.atlassian.net/browse/PROJ-2",
      },
    },
    {
      id: second,
      title: "Export header",
      body: "",
      after: [first],
      selected: false,
      outcome: { type: "failed", message: "Jira refused the type." },
    },
  ],
  createdAt: "2026-12-07T09:00:00.000Z",
  updatedAt: "2026-12-07T09:00:00.000Z",
};

describe("WorkProposalStore", () => {
  it.effect("round-trips a proposal with its entries and outcomes", () =>
    Effect.gen(function* () {
      const store = yield* WorkProposalStore.WorkProposalStore;
      yield* store.insert(proposal);

      assert.deepStrictEqual(yield* store.get(proposal.id), Option.some(proposal));
      assert.deepStrictEqual(yield* store.latestForThread(threadId), Option.some(proposal));
      // Absent optional fields stay absent rather than reading back as null.
      const bare: WorkProposal = {
        ...proposal,
        id: WorkProposalId.make("proposal-bare"),
        threadId: ThreadId.make("thread-other"),
        state: "closed",
        entries: [{ id: first, title: "Only", body: "", after: [], selected: true }],
      };
      const { parent: _parent, note: _note, ...withoutOptionals } = bare;
      yield* store.insert(withoutOptionals);
      assert.deepStrictEqual(yield* store.get(bare.id), Option.some(withoutOptionals));
      assert.deepStrictEqual([...(yield* store.listThreadIds)].sort(), [
        "thread-other",
        "thread-plan",
      ]);
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("replaces only at the expected revision", () =>
    Effect.gen(function* () {
      const store = yield* WorkProposalStore.WorkProposalStore;
      yield* store.insert(proposal);
      const next = { ...proposal, revision: 1, state: "closed" as const };

      assert.isFalse(yield* store.replace({ ...next, revision: 6 }, 5));
      assert.isTrue(yield* store.replace(next, 0));
      assert.isFalse(yield* store.replace({ ...next, revision: 2 }, 0));
      assert.deepStrictEqual(yield* store.get(proposal.id), Option.some(next));
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("reads a thread's open proposal before its closed ones, and deletes them all", () =>
    Effect.gen(function* () {
      const store = yield* WorkProposalStore.WorkProposalStore;
      const closed = { ...proposal, state: "closed" as const };
      const open = {
        ...proposal,
        id: WorkProposalId.make("proposal-2"),
        createdAt: "2026-12-06T09:00:00.000Z",
      };
      yield* store.insert(closed);
      yield* store.insert(open);
      assert.deepStrictEqual(yield* store.latestForThread(threadId), Option.some(open));
      // A thread has one open proposal at most.
      const second = yield* store
        .insert({ ...open, id: WorkProposalId.make("proposal-3") })
        .pipe(Effect.flip);
      assert.strictEqual(second._tag, "WorkStoreError");

      assert.strictEqual(yield* store.deleteByThread(threadId), 2);
      assert.deepStrictEqual(yield* store.latestForThread(threadId), Option.none());
      assert.strictEqual(yield* store.deleteByThread(threadId), 0);
    }).pipe(Effect.provide(persistence)),
  );
});
