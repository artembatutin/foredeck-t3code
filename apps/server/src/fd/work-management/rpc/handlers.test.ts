import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { AuthSessionId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WORK_WS_METHODS,
  WorkError,
  type WorkProposal,
} from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";

import * as ServerRuntimeStartup from "../../../serverRuntimeStartup.ts";
import { fakeAdapter, makeHarness, markdownConfig, owner, projectRow } from "../testkit/fakes.ts";
import * as WorkService from "../WorkService.ts";
import * as WorkThreads from "../WorkThreads.ts";
import { actorFromSession, wsHandlers } from "./handlers.ts";

const alpha = ProjectId.make("project-alpha");
const threadId = ThreadId.make("thread-plan");

const session = (scopes: Parameters<typeof actorFromSession>[0]["scopes"]) =>
  actorFromSession({ sessionId: AuthSessionId.make("session-1"), scopes });

/** The Work handlers of one session over the service on an in-memory database. */
const setup = Effect.gen(function* () {
  const work = yield* WorkService.WorkService;
  const handlersFor = (scopes: Parameters<typeof session>[0]) =>
    wsHandlers({
      work,
      workThreads: WorkThreads.WorkThreads.of({} as WorkThreads.WorkThreads["Service"]),
      startup: ServerRuntimeStartup.ServerRuntimeStartup.of(
        {} as ServerRuntimeStartup.ServerRuntimeStartup["Service"],
      ),
      actor: session(scopes),
    });
  const source = yield* work.saveSource(owner, {
    projectId: alpha,
    label: "Tasks",
    config: markdownConfig("tasks"),
  });
  const { proposal } = yield* work.proposeItems(owner, {
    threadId,
    sourceId: source.sourceId,
    items: [
      { title: "Schema", body: "" },
      { title: "API", body: "", after: [1] },
    ],
  });
  return {
    handlers: handlersFor([AuthWorkReadScope, AuthWorkWriteScope]),
    reader: handlersFor([AuthWorkReadScope]),
    handlersFor,
    sourceId: source.sourceId,
    proposal,
  };
});

const harnessed = () => {
  const markdown = fakeAdapter("markdown");
  const harness = makeHarness([markdown.adapter]);
  harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
  return { markdown, harness };
};

const entries = (proposal: WorkProposal) =>
  proposal.entries.map(({ outcome: _outcome, ...entry }) => entry);

describe("Work proposal RPC handlers", () => {
  it.effect("reads a thread's proposal, and null for a thread without one", () => {
    const { harness } = harnessed();
    return Effect.gen(function* () {
      const { reader, proposal } = yield* setup;
      const read = yield* reader[WORK_WS_METHODS.workProposalsGet]({ threadId });
      assert.deepStrictEqual(read, { proposal });
      const none = yield* reader[WORK_WS_METHODS.workProposalsGet]({
        threadId: ThreadId.make("other"),
      });
      assert.deepStrictEqual(none, { proposal: null });
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("saves the owner's edits, answers a stale save with the current proposal", () => {
    const { harness } = harnessed();
    return Effect.gen(function* () {
      const { handlers, reader, proposal } = yield* setup;
      const saved = yield* handlers[WORK_WS_METHODS.workProposalsSave]({
        proposalId: proposal.id,
        expectedRevision: 0,
        entries: entries(proposal).map((entry) => ({ ...entry, title: `${entry.title}!` })),
      });
      assert.isFalse(saved.stale);
      assert.deepStrictEqual(
        saved.proposal.entries.map((entry) => entry.title),
        ["Schema!", "API!"],
      );
      const stale = yield* handlers[WORK_WS_METHODS.workProposalsSave]({
        proposalId: proposal.id,
        expectedRevision: 0,
        entries: entries(proposal),
      });
      assert.deepStrictEqual(stale, { proposal: saved.proposal, stale: true });
      // A session without the write grant is refused with the wire error.
      const denied = yield* reader[WORK_WS_METHODS.workProposalsSave]({
        proposalId: proposal.id,
        expectedRevision: 1,
        entries: entries(proposal),
      }).pipe(Effect.flip);
      assert.instanceOf(denied, WorkError);
      assert.strictEqual(denied.reason, "forbidden");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("creates the selected entries and closes the finished proposal", () => {
    const { markdown, harness } = harnessed();
    return Effect.gen(function* () {
      const { handlers, proposal } = yield* setup;
      const created = yield* handlers[WORK_WS_METHODS.workProposalsCreate]({
        proposalId: proposal.id,
        expectedRevision: 0,
      });
      assert.isFalse(created.stale);
      assert.strictEqual(markdown.count("create"), 2);
      assert.deepStrictEqual(
        created.proposal.entries.map((entry) => entry.outcome?.type),
        ["created", "created"],
      );
      assert.strictEqual(created.proposal.state, "closed");
      const closed = yield* handlers[WORK_WS_METHODS.workProposalsCreate]({
        proposalId: proposal.id,
        expectedRevision: created.proposal.revision,
      }).pipe(Effect.flip);
      assert.strictEqual(closed.reason, "conflict");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("closes a proposal on the owner's word", () => {
    const { markdown, harness } = harnessed();
    return Effect.gen(function* () {
      const { handlers, reader, proposal } = yield* setup;
      const closed = yield* handlers[WORK_WS_METHODS.workProposalsClose]({
        proposalId: proposal.id,
      });
      assert.strictEqual(closed.state, "closed");
      assert.strictEqual(markdown.count("create"), 0);
      assert.deepStrictEqual(yield* reader[WORK_WS_METHODS.workProposalsGet]({ threadId }), {
        proposal: closed,
      });
      const denied = yield* reader[WORK_WS_METHODS.workProposalsClose]({
        proposalId: proposal.id,
      }).pipe(Effect.flip);
      assert.strictEqual(denied.reason, "forbidden");
    }).pipe(Effect.provide(harness.layer));
  });
});

describe("Work workflow RPC handler", () => {
  it.effect("answers a read-only session and refuses one without the read scope", () => {
    const { markdown, harness } = harnessed();
    return Effect.gen(function* () {
      const { reader, handlersFor, sourceId } = yield* setup;
      const read = yield* reader[WORK_WS_METHODS.workSourcesWorkflow]({ sourceId });
      assert.deepStrictEqual(
        read.statuses.map((status) => status.status),
        ["todo", "in_progress", "done", "cancelled"],
      );
      const writer = handlersFor([AuthWorkWriteScope]);
      const denied = yield* writer[WORK_WS_METHODS.workSourcesWorkflow]({ sourceId }).pipe(
        Effect.flip,
      );
      assert.instanceOf(denied, WorkError);
      assert.strictEqual(denied.reason, "forbidden");
      assert.strictEqual(markdown.count("workflow"), 1);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe("Work open items RPC handler", () => {
  it.effect("answers a read-only session and refuses one without the read scope", () => {
    const { harness } = harnessed();
    return Effect.gen(function* () {
      const { reader, handlersFor, sourceId } = yield* setup;
      const read = yield* reader[WORK_WS_METHODS.workItemsOpen]({ sourceId });
      assert.strictEqual(read.more, false);
      const writer = handlersFor([AuthWorkWriteScope]);
      const denied = yield* writer[WORK_WS_METHODS.workItemsOpen]({ sourceId }).pipe(Effect.flip);
      assert.instanceOf(denied, WorkError);
      assert.strictEqual(denied.reason, "forbidden");
    }).pipe(Effect.provide(harness.layer));
  });
});
