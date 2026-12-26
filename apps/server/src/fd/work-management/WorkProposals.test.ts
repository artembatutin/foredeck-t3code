import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  type WorkItemCreateInput,
  type WorkSourceConfig,
  type WorkSourceKind,
  type WorkProposal,
  type WorkProposalEntry,
  type WorkProposalEntryEdit,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";

import { WorkInvalid } from "./errors.ts";
import type { WorkSourceAdapter } from "./sources/WorkSourceAdapter.ts";
import {
  fakeAdapter,
  jiraConfig,
  makeHarness,
  markdownConfig,
  owner,
  projectRow,
  reader,
} from "./testkit/fakes.ts";
import * as WorkService from "./WorkService.ts";
import { WorkOwnedLabels, type WorkProposedItem } from "./WorkProposals.ts";

const alpha = ProjectId.make("project-alpha");
const beta = ProjectId.make("project-beta");
const threadId = ThreadId.make("thread-plan");
const epic = WorkItemId.make("EPIC-1");

/**
 * The fake source, recording every create it is asked for. A title in `refused` fails its create;
 * a created item carries the parent and blockers it was created with, as Jira's does. While
 * `response` is set, a create makes its item at the source and then waits for it to be released
 * before answering, as a response still in flight does.
 */
const recordingSource = (
  kind: WorkSourceKind = "markdown",
  /** Whether an item of the type takes an estimate; the source has none when absent. */
  estimates?: (type: string | undefined) => boolean,
) => {
  // Jira item ids are canonical in upper case, so its items get keys a read finds.
  const fake = fakeAdapter(kind, kind === "jira" ? { mintId: (n) => `ONE-${n}` } : {});
  const creates: Array<WorkItemCreateInput> = [];
  const refused = new Set<string>();
  const gate: {
    response: {
      readonly entered: Deferred.Deferred<void>;
      readonly release: Deferred.Deferred<void>;
    } | null;
  } = { response: null };
  const adapter: WorkSourceAdapter = {
    ...fake.adapter,
    types: true,
    ...(estimates === undefined
      ? {}
      : { estimates: (_runtime, input) => Effect.sync(() => estimates(input.type)) }),
    create: (runtime, input, actor) =>
      Effect.suspend(() => {
        creates.push(input);
        if (refused.has(input.title)) {
          return Effect.fail(new WorkInvalid({ detail: `The source refused ${input.title}.` }));
        }
        return fake.adapter.create(runtime, input, actor).pipe(
          Effect.map((item) => ({
            ...item,
            parent: input.parent ?? null,
            blockedBy: input.blockedBy ?? [],
          })),
          Effect.tap(() => {
            const response = gate.response;
            return response === null
              ? Effect.void
              : Deferred.succeed(response.entered, undefined).pipe(
                  Effect.andThen(Deferred.await(response.release)),
                );
          }),
        );
      }),
  };
  const harness = makeHarness([adapter]);
  harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
  harness.projects.set(beta, projectRow(beta, "/projects/beta"));
  return { fake, creates, refused, gate, harness };
};

const item = (title: string, after?: ReadonlyArray<number>): WorkProposedItem => ({
  title,
  body: `${title} body`,
  ...(after === undefined ? {} : { after }),
});

const withSource = Effect.gen(function* () {
  const work = yield* WorkService.WorkService;
  const source = yield* work.saveSource(owner, {
    projectId: alpha,
    label: "Tasks",
    config: markdownConfig("tasks"),
  });
  return { work, sourceId: source.sourceId };
});

const titles = (entries: ReadonlyArray<WorkProposalEntry>) => entries.map((entry) => entry.title);
const outcomeOf = (proposal: WorkProposal, title: string) =>
  proposal.entries.find((entry) => entry.title === title)?.outcome;
const createdId = (proposal: WorkProposal, title: string) => {
  const outcome = outcomeOf(proposal, title);
  return outcome?.type === "created" ? outcome.ref.itemId : undefined;
};
/** The proposal's entries as a save sends them back, with `edit` applied to each. */
const edits = (
  proposal: WorkProposal,
  edit: (entry: WorkProposalEntry) => Partial<WorkProposalEntryEdit> = () => ({}),
) => proposal.entries.map(({ outcome: _outcome, ...entry }) => ({ ...entry, ...edit(entry) }));

describe("Work proposals", () => {
  it.effect("keeps a thread's list for the owner and writes nothing to the source", () => {
    const { fake, harness } = recordingSource();
    return Effect.gen(function* () {
      const { work, sourceId } = yield* withSource;
      // A reader is what a plan-mode thread acts as.
      const { proposal, kept } = yield* work.proposeItems(reader, {
        threadId,
        sourceId,
        parent: WorkItemId.make("EPIC-1"),
        note: "Two steps.",
        items: [item("Schema", []), { ...item("API", [1]), type: "Story", priority: "high" }],
      });
      assert.strictEqual(kept, 0);
      assert.strictEqual(fake.count("create"), 0);
      assert.deepInclude(proposal, {
        threadId,
        projectId: alpha,
        sourceId,
        parent: epic,
        note: "Two steps.",
        revision: 0,
        state: "open",
      });
      const [schema, api] = proposal.entries;
      assert.deepStrictEqual(api, {
        id: api!.id,
        title: "API",
        body: "API body",
        type: "Story",
        priority: "high",
        after: [schema!.id],
        selected: true,
      });
      assert.deepStrictEqual((yield* work.readProposal(owner, { threadId })).proposal, proposal);
      assert.deepStrictEqual(
        (yield* work.readProposal(owner, { threadId: ThreadId.make("other") })).proposal,
        null,
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "refuses a cycle, an out-of-range position and an unknown source with the reason",
    () => {
      const { harness } = recordingSource();
      return Effect.gen(function* () {
        const { work, sourceId } = yield* withSource;
        const refusal = (items: ReadonlyArray<WorkProposedItem>, source = sourceId) =>
          work.proposeItems(owner, { threadId, sourceId: source, items }).pipe(Effect.flip);

        const cycle = yield* refusal([item("A", [3]), item("B", [1]), item("C", [2])]);
        assert.strictEqual(cycle._tag, "WorkInvalid");
        assert.strictEqual(
          cycle.message,
          "The dependencies form a cycle: item 1 comes after item 3 comes after item 2 comes after item 1.",
        );
        const range = yield* refusal([item("A"), item("B", [3])]);
        assert.strictEqual(range.message, "Item 2 comes after 3, but the list has 2 items.");
        const self = yield* refusal([item("A", [1])]);
        assert.strictEqual(self.message, "Item 1 cannot come after itself.");
        const unknown = yield* refusal(
          [item("A")],
          WorkSourceId.make("11111111-1111-4111-8111-111111111111"),
        );
        assert.strictEqual(unknown._tag, "WorkSourceNotFound");
        assert.strictEqual((yield* work.readProposal(owner, { threadId })).proposal, null);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect(
    "replaces the entries a second proposal finds without an item and keeps created ones",
    () => {
      const { harness } = recordingSource();
      return Effect.gen(function* () {
        const { work, sourceId } = yield* withSource;
        const first = yield* work.proposeItems(owner, {
          threadId,
          sourceId,
          items: [item("Keep"), item("Drop", [1])],
        });
        const deselected = yield* work.saveProposal(owner, {
          proposalId: first.proposal.id,
          expectedRevision: 0,
          entries: edits(first.proposal, (entry) => ({ selected: entry.title === "Keep" })),
        });
        const created = yield* work.createProposalItems(owner, {
          proposalId: first.proposal.id,
          expectedRevision: deselected.proposal.revision,
        });
        assert.isDefined(createdId(created.proposal, "Keep"));

        const second = yield* work.proposeItems(owner, {
          threadId,
          sourceId,
          items: [item("New one"), item("New two", [1])],
        });
        assert.strictEqual(second.kept, 1);
        assert.strictEqual(second.proposal.id, first.proposal.id);
        assert.isAbove(second.proposal.revision, created.proposal.revision);
        assert.deepStrictEqual(titles(second.proposal.entries), ["Keep", "New one", "New two"]);
        assert.deepStrictEqual(
          second.proposal.entries[0],
          created.proposal.entries.find((entry) => entry.title === "Keep"),
        );
        assert.deepStrictEqual(second.proposal.entries[2]!.after, [second.proposal.entries[1]!.id]);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  describe("estimates", () => {
    it.effect("carries an entry's estimate to its create, and a save without it keeps it", () => {
      const { creates, harness } = recordingSource("markdown", () => true);
      return Effect.gen(function* () {
        const { work, sourceId } = yield* withSource;
        const { proposal } = yield* work.proposeItems(owner, {
          threadId,
          sourceId,
          items: [{ ...item("Sized"), estimate: "1d 4h" }, item("Unsized")],
        });
        assert.strictEqual(proposal.entries[0]?.estimate, "1d 4h");
        assert.notProperty(proposal.entries[1], "estimate");
        // A client built before estimates sends each entry without the key.
        const saved = yield* work.saveProposal(owner, {
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          entries: edits(proposal, (entry) => ({ title: `${entry.title} edited` })).map(
            ({ estimate: _estimate, ...entry }) => entry,
          ),
        });
        assert.strictEqual(saved.proposal.entries[0]?.estimate, "1d 4h");
        assert.notProperty(saved.proposal.entries[1], "estimate");
        yield* work.createProposalItems(owner, {
          proposalId: proposal.id,
          expectedRevision: saved.proposal.revision,
        });
        assert.deepStrictEqual(
          creates.map((input) => [input.title, input.estimate]),
          [
            ["Sized edited", "1d 4h"],
            ["Unsized edited", undefined],
          ],
        );
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("stores an estimate a save clears as none, and creates the item without one", () => {
      const { creates, harness } = recordingSource("markdown", () => true);
      return Effect.gen(function* () {
        const { work, sourceId } = yield* withSource;
        const { proposal } = yield* work.proposeItems(owner, {
          threadId,
          sourceId,
          items: [
            { ...item("Cleared"), estimate: "1d 4h" },
            { ...item("Changed"), estimate: "2h" },
          ],
        });
        const saved = yield* work.saveProposal(owner, {
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          entries: edits(proposal, (entry) => ({
            estimate: entry.title === "Cleared" ? null : "3h",
          })),
        });
        assert.notProperty(saved.proposal.entries[0], "estimate");
        assert.strictEqual(saved.proposal.entries[1]?.estimate, "3h");
        yield* work.createProposalItems(owner, {
          proposalId: proposal.id,
          expectedRevision: saved.proposal.revision,
        });
        assert.deepStrictEqual(
          creates.map((input) => [input.title, input.estimate]),
          [
            ["Cleared", undefined],
            ["Changed", "3h"],
          ],
        );
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("refuses one proposed to a source without estimates, and keeps no list", () => {
      const { harness } = recordingSource();
      return Effect.gen(function* () {
        const { work, sourceId } = yield* withSource;
        const refused = yield* work
          .proposeItems(owner, {
            threadId,
            sourceId,
            items: [item("Plain"), { ...item("Sized"), estimate: "4h" }],
          })
          .pipe(Effect.flip);
        assert.strictEqual(refused._tag, "WorkUnsupported");
        assert.strictEqual(
          refused.message,
          "Item 2 has an estimate, but this source takes no estimates.",
        );
        assert.strictEqual((yield* work.readProposal(owner, { threadId })).proposal, null);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("refuses one on a type that takes none, and one not in the form", () => {
      const { harness } = recordingSource("markdown", (type) => type !== "Epic");
      return Effect.gen(function* () {
        const { work, sourceId } = yield* withSource;
        const refusal = (items: ReadonlyArray<WorkProposedItem>) =>
          work.proposeItems(owner, { threadId, sourceId, items }).pipe(Effect.flip);
        const typed = yield* refusal([{ ...item("Big"), type: "Epic", estimate: "2w" }]);
        assert.strictEqual(
          typed.message,
          "Item 1 has an estimate, but its type, Epic, takes none in this tracker.",
        );
        const malformed = yield* refusal([{ ...item("Odd"), estimate: "4 hours" }]);
        assert.strictEqual(malformed._tag, "WorkInvalid");
        assert.include(malformed.message, "4h, 1d 4h or 30m");
        const ok = yield* work.proposeItems(owner, {
          threadId,
          sourceId,
          items: [{ ...item("Small"), type: "Story", estimate: "30m" }],
        });
        assert.strictEqual(ok.proposal.entries[0]?.estimate, "30m");
      }).pipe(Effect.provide(harness.layer));
    });
  });

  it.effect("answers a stale save with the current proposal and writes nothing", () => {
    const { harness } = recordingSource();
    return Effect.gen(function* () {
      const { work, sourceId } = yield* withSource;
      const { proposal } = yield* work.proposeItems(owner, {
        threadId,
        sourceId,
        items: [item("A"), item("B")],
      });
      const saved = yield* work.saveProposal(owner, {
        proposalId: proposal.id,
        expectedRevision: 0,
        entries: edits(proposal, (entry) => ({ title: `${entry.title} edited` })).reverse(),
      });
      assert.isFalse(saved.stale);
      assert.strictEqual(saved.proposal.revision, 1);
      assert.deepStrictEqual(titles(saved.proposal.entries), ["B edited", "A edited"]);

      const stale = yield* work.saveProposal(owner, {
        proposalId: proposal.id,
        expectedRevision: 0,
        entries: edits(proposal, () => ({ title: "Lost" })),
      });
      assert.isTrue(stale.stale);
      assert.deepStrictEqual(stale.proposal, saved.proposal);
      assert.deepStrictEqual(
        (yield* work.readProposal(owner, { threadId })).proposal,
        saved.proposal,
      );

      // A save that would make a cycle is refused like a proposal's.
      const [b, a] = saved.proposal.entries;
      const cycle = yield* work
        .saveProposal(owner, {
          proposalId: proposal.id,
          expectedRevision: 1,
          entries: edits(saved.proposal, (entry) => ({
            after: [entry.id === a!.id ? b!.id : a!.id],
          })),
        })
        .pipe(Effect.flip);
      assert.strictEqual(cycle._tag, "WorkInvalid");
      // The owner edits; a reader cannot.
      const denied = yield* work
        .saveProposal(reader, {
          proposalId: proposal.id,
          expectedRevision: 1,
          entries: edits(saved.proposal),
        })
        .pipe(Effect.flip);
      assert.strictEqual(denied._tag, "WorkPermissionDenied");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("removes an entry a save leaves out, but never a created one", () => {
    const { harness } = recordingSource();
    return Effect.gen(function* () {
      const { work, sourceId } = yield* withSource;
      const { proposal } = yield* work.proposeItems(owner, {
        threadId,
        sourceId,
        items: [item("Made"), item("Gone"), item("Stays")],
      });
      const selected = yield* work.saveProposal(owner, {
        proposalId: proposal.id,
        expectedRevision: 0,
        entries: edits(proposal, (entry) => ({ selected: entry.title === "Made" })),
      });
      const created = yield* work.createProposalItems(owner, {
        proposalId: proposal.id,
        expectedRevision: selected.proposal.revision,
      });
      const kept = edits(created.proposal).filter((entry) => entry.title !== "Gone");
      const removed = yield* work.saveProposal(owner, {
        proposalId: proposal.id,
        expectedRevision: created.proposal.revision,
        entries: kept,
      });
      assert.isFalse(removed.stale);
      assert.deepStrictEqual(titles(removed.proposal.entries), ["Made", "Stays"]);
      assert.isDefined(createdId(removed.proposal, "Made"));

      const refused = yield* work
        .saveProposal(owner, {
          proposalId: proposal.id,
          expectedRevision: removed.proposal.revision,
          entries: edits(removed.proposal).filter((entry) => entry.title !== "Made"),
        })
        .pipe(Effect.flip);
      assert.strictEqual(refused._tag, "WorkInvalid");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "creates the selected entries in dependency order with parent, type and blockers",
    () => {
      const { creates, harness } = recordingSource();
      return Effect.gen(function* () {
        const { work, sourceId } = yield* withSource;
        // Listed before what it depends on, so list order alone would create it first.
        const { proposal } = yield* work.proposeItems(owner, {
          threadId,
          sourceId,
          parent: WorkItemId.make("EPIC-1"),
          items: [
            { ...item("UI", [2, 3]), type: "Story", labels: ["web"] },
            { ...item("API", [3]), type: "Task" },
            item("Schema"),
          ],
        });
        const result = yield* work.createProposalItems(owner, {
          proposalId: proposal.id,
          expectedRevision: 0,
        });
        assert.isFalse(result.stale);
        assert.deepStrictEqual(
          creates.map((input) => input.title),
          ["Schema", "API", "UI"],
        );
        const schema = createdId(result.proposal, "Schema")!;
        const api = createdId(result.proposal, "API")!;
        assert.deepStrictEqual(creates[0], {
          sourceId,
          title: "Schema",
          body: "Schema body",
          parent: WorkItemId.make("EPIC-1"),
          clientRequestId: `proposal:${proposal.id}:${proposal.entries[2]!.id}`,
        });
        assert.deepInclude(creates[1], { type: "Task", parent: epic, blockedBy: [schema] });
        assert.deepInclude(creates[2], {
          type: "Story",
          labels: ["web"],
          parent: epic,
          blockedBy: [api, schema],
        });
        assert.deepInclude(outcomeOf(result.proposal, "UI"), { type: "created", url: null });
        // Every entry has an item, so the proposal is done.
        assert.strictEqual(result.proposal.state, "closed");
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("drops a dependency on an entry that was not selected", () => {
    const { creates, harness } = recordingSource();
    return Effect.gen(function* () {
      const { work, sourceId } = yield* withSource;
      const { proposal } = yield* work.proposeItems(owner, {
        threadId,
        sourceId,
        items: [item("Skipped"), item("Wanted", [1])],
      });
      const saved = yield* work.saveProposal(owner, {
        proposalId: proposal.id,
        expectedRevision: 0,
        entries: edits(proposal, (entry) => ({ selected: entry.title === "Wanted" })),
      });
      const result = yield* work.createProposalItems(owner, {
        proposalId: proposal.id,
        expectedRevision: saved.proposal.revision,
      });
      assert.deepStrictEqual(
        creates.map((input) => input.title),
        ["Wanted"],
      );
      assert.isUndefined(creates[0]!.blockedBy);
      assert.isUndefined(outcomeOf(result.proposal, "Skipped"));
      // The unselected entry has no item, so the proposal stays open for it.
      assert.strictEqual(result.proposal.state, "open");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("stops a failed entry's dependents and not its siblings", () => {
    const { creates, refused, harness } = recordingSource();
    return Effect.gen(function* () {
      const { work, sourceId } = yield* withSource;
      refused.add("Broken");
      const { proposal } = yield* work.proposeItems(owner, {
        threadId,
        sourceId,
        items: [item("Broken"), item("Dependent", [1]), item("Sibling"), item("Transitive", [2])],
      });
      const result = yield* work.createProposalItems(owner, {
        proposalId: proposal.id,
        expectedRevision: 0,
      });
      assert.deepStrictEqual(
        creates.map((input) => input.title),
        ["Broken", "Sibling"],
      );
      assert.deepStrictEqual(outcomeOf(result.proposal, "Broken"), {
        type: "failed",
        message: "The source refused Broken.",
      });
      assert.deepStrictEqual(outcomeOf(result.proposal, "Dependent"), {
        type: "failed",
        message: 'Not tried: it comes after "Broken", which was not created.',
      });
      assert.deepStrictEqual(outcomeOf(result.proposal, "Transitive"), {
        type: "failed",
        message: 'Not tried: it comes after "Dependent", which was not created.',
      });
      assert.strictEqual(outcomeOf(result.proposal, "Sibling")?.type, "created");
      assert.strictEqual(result.proposal.state, "open");

      // Once the source accepts it, a retry makes the failed entries and leaves the created one.
      refused.clear();
      const retried = yield* work.createProposalItems(owner, {
        proposalId: proposal.id,
        expectedRevision: result.proposal.revision,
      });
      assert.deepStrictEqual(creates.map((input) => input.title).slice(2), [
        "Broken",
        "Dependent",
        "Transitive",
      ]);
      assert.strictEqual(retried.proposal.state, "closed");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("creates each item once when create is called twice", () => {
    const { fake, harness } = recordingSource();
    return Effect.gen(function* () {
      const { work, sourceId } = yield* withSource;
      const { proposal } = yield* work.proposeItems(owner, {
        threadId,
        sourceId,
        items: [item("A"), item("B", [1]), item("Later")],
      });
      const saved = yield* work.saveProposal(owner, {
        proposalId: proposal.id,
        expectedRevision: 0,
        entries: edits(proposal, (entry) => ({ selected: entry.title !== "Later" })),
      });
      const both = yield* Effect.all(
        [
          work.createProposalItems(owner, {
            proposalId: proposal.id,
            expectedRevision: saved.proposal.revision,
          }),
          work.createProposalItems(owner, {
            proposalId: proposal.id,
            expectedRevision: saved.proposal.revision,
          }),
        ],
        { concurrency: "unbounded" },
      );
      assert.strictEqual(fake.count("create"), 2);
      // The second call saw the first one's outcomes, so it answers with them as stale.
      assert.deepStrictEqual(both.map((result) => result.stale).sort(), [false, true]);
      const current = (yield* work.readProposal(owner, { threadId })).proposal!;
      // Another session, as after a restart: no request replay is left, only stored outcomes.
      const again = yield* work.createProposalItems(
        { ...owner, id: "session:after-restart" },
        {
          proposalId: proposal.id,
          expectedRevision: current.revision,
        },
      );
      assert.strictEqual(fake.count("create"), 2);
      assert.deepStrictEqual(again.proposal.entries, current.entries);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("finishes an entry whose create reached the source when the client drops", () => {
    const { creates, gate, harness } = recordingSource();
    return Effect.gen(function* () {
      const { work, sourceId } = yield* withSource;
      const { proposal } = yield* work.proposeItems(owner, {
        threadId,
        sourceId,
        items: [item("First"), item("Second")],
      });
      const response = {
        entered: yield* Deferred.make<void>(),
        release: yield* Deferred.make<void>(),
      };
      gate.response = response;
      const running = yield* work
        .createProposalItems(owner, { proposalId: proposal.id, expectedRevision: 0 })
        .pipe(Effect.forkChild);
      // The source made First; its answer is still on the way when the client goes.
      yield* Deferred.await(response.entered);
      const dropped = yield* Fiber.interrupt(running).pipe(Effect.forkChild);
      // Lets the interrupt reach the create before its answer arrives.
      yield* Effect.yieldNow;
      gate.response = null;
      yield* Deferred.succeed(response.release, undefined);
      yield* Fiber.join(dropped);

      const stored = (yield* work.readProposal(owner, { threadId })).proposal!;
      assert.strictEqual(outcomeOf(stored, "First")?.type, "created");
      // The batch stopped after First: Second was never tried.
      assert.isUndefined(outcomeOf(stored, "Second"));
      // The owner retries from another session, where no request replay is left.
      const retried = yield* work.createProposalItems(
        { ...owner, id: "session:retry" },
        { proposalId: proposal.id, expectedRevision: stored.revision },
      );
      assert.deepStrictEqual(
        creates.map((input) => input.title),
        ["First", "Second"],
      );
      assert.strictEqual(retried.proposal.state, "closed");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("closes on the owner's word, after which it takes no edits or creates", () => {
    const { fake, harness } = recordingSource();
    return Effect.gen(function* () {
      const { work, sourceId } = yield* withSource;
      const { proposal } = yield* work.proposeItems(owner, {
        threadId,
        sourceId,
        items: [item("A")],
      });
      const closed = yield* work.closeProposal(owner, { proposalId: proposal.id });
      assert.strictEqual(closed.state, "closed");
      assert.strictEqual(closed.revision, 1);
      const create = yield* work
        .createProposalItems(owner, { proposalId: proposal.id, expectedRevision: 1 })
        .pipe(Effect.flip);
      assert.strictEqual(create._tag, "WorkConflict");
      assert.strictEqual(fake.count("create"), 0);
      // The thread's next proposal is a new one.
      const next = yield* work.proposeItems(owner, { threadId, sourceId, items: [item("B")] });
      assert.notStrictEqual(next.proposal.id, proposal.id);
      assert.deepStrictEqual(
        (yield* work.readProposal(owner, { threadId })).proposal,
        next.proposal,
      );
    }).pipe(Effect.provide(harness.layer));
  });

  describe("labels inherited from the parent", () => {
    /** Proposes `entries` under a parent created with `parentLabels`, then creates them. */
    const createUnder = (
      sourceId: WorkSourceId,
      parentLabels: ReadonlyArray<string>,
      entries: ReadonlyArray<WorkProposedItem>,
    ) =>
      Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const parent = yield* work.createItem(owner, {
          sourceId,
          title: "Epic",
          labels: [...parentLabels],
        });
        const { proposal } = yield* work.proposeItems(owner, {
          threadId,
          sourceId,
          parent: parent.ref.itemId,
          items: entries,
        });
        return yield* work.createProposalItems(owner, {
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
        });
      });

    it.effect("gives a child the parent's labels followed by its own, each once", () => {
      const { creates, harness } = recordingSource();
      return Effect.gen(function* () {
        const { sourceId } = yield* withSource;
        yield* createUnder(
          sourceId,
          ["team-web", "area-auth"],
          [{ ...item("Own"), labels: ["area-auth", "small"] }, item("Bare")],
        );
        assert.deepStrictEqual(creates[1]!.labels, ["team-web", "area-auth", "small"]);
        assert.deepStrictEqual(creates[2]!.labels, ["team-web", "area-auth"]);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("never passes on a declared label, but keeps it on an entry that names it", () => {
      const { creates, harness } = recordingSource();
      return Effect.gen(function* () {
        const { sourceId } = yield* withSource;
        yield* createUnder(
          sourceId,
          ["team-web", "queued"],
          [item("Plain"), { ...item("Asked"), labels: ["queued"] }],
        );
        assert.deepStrictEqual(creates[1]!.labels, ["team-web"]);
        assert.deepStrictEqual(creates[2]!.labels, ["team-web", "queued"]);
      }).pipe(
        Effect.provide(
          harness.layer.pipe(Layer.provide(Layer.succeed(WorkOwnedLabels, ["queued"]))),
        ),
      );
    });

    it.effect("never passes on a labelled Jira source's repository labels", () => {
      const { creates, harness } = recordingSource("jira");
      return Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const save = (projectId: ProjectId, label: string) =>
          work.saveSource(owner, {
            projectId,
            label,
            config: { ...jiraConfig("ONE"), label } as WorkSourceConfig,
            apiToken: "token-1",
          });
        const web = yield* save(alpha, "repo-web");
        yield* save(beta, "repo-api");
        yield* createUnder(web.sourceId, ["repo-web", "repo-api", "team-web"], [item("Child")]);
        assert.deepStrictEqual(creates[1]!.labels, ["team-web"]);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("creates the entries with their own labels when the parent cannot be read", () => {
      const { creates, harness } = recordingSource();
      const warnings: Array<string> = [];
      const captured = Logger.layer(
        [
          Logger.make(({ logLevel, message }) => {
            const [first] = Array.isArray(message) ? message : [message];
            if (logLevel === "Warn" && typeof first === "string") warnings.push(first);
          }),
        ],
        { mergeWithExisting: false },
      );
      return Effect.gen(function* () {
        const { work, sourceId } = yield* withSource;
        const { proposal } = yield* work.proposeItems(owner, {
          threadId,
          sourceId,
          parent: WorkItemId.make("MISSING-1"),
          items: [{ ...item("Own"), labels: ["small"] }, item("Bare")],
        });
        const created = yield* work.createProposalItems(owner, {
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
        });
        assert.isDefined(createdId(created.proposal, "Own"));
        assert.isDefined(createdId(created.proposal, "Bare"));
        assert.deepStrictEqual(
          creates.map((input) => input.labels),
          [["small"], undefined],
        );
        assert.deepStrictEqual(warnings, ["proposal parent labels not read"]);
      }).pipe(Effect.provide(Layer.merge(harness.layer, captured)));
    });

    it.effect("creates what the entries name when the proposal has no parent", () => {
      const { creates, fake, harness } = recordingSource();
      return Effect.gen(function* () {
        const { work, sourceId } = yield* withSource;
        const { proposal } = yield* work.proposeItems(owner, {
          threadId,
          sourceId,
          items: [{ ...item("Own"), labels: ["small"] }, item("Bare")],
        });
        yield* work.createProposalItems(owner, {
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
        });
        assert.deepStrictEqual(
          creates.map((input) => input.labels),
          [["small"], undefined],
        );
        assert.isFalse(fake.calls.some((call) => call.startsWith("get:")));
      }).pipe(Effect.provide(harness.layer));
    });
  });
});
