/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import { assert, describe, it } from "@effect/vitest";
import { AuthSessionId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import type { Caller } from "../../mcp/threadAccess.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as AssistantHandoff from "../assistant-handoff/index.ts";
import { WorkService } from "../work-management/index.ts";
import * as HandoffBackend from "./handoffBackend.ts";
import { type BriefPatch, briefScopeHash } from "./portfolio.ts";
import * as PortfolioStore from "./PortfolioStore.ts";
import * as ProjectAssistant from "./ProjectAssistant.ts";
import * as WorkCapture from "./WorkCapture.ts";
import * as WorkCaptureStore from "./WorkCaptureStore.ts";

type Backend = typeof HandoffBackend.HandoffBackend.Service;

const alpha = ProjectId.make("alpha");
const tasks: HandoffBackend.HandoffSource = {
  sourceId: WorkSourceId.make("11111111-1111-4111-8111-111111111111"),
  kind: "markdown",
  label: "Tasks",
  identity: ".foredeck/work",
  version: 1,
};
const plans: HandoffBackend.HandoffSource = {
  sourceId: WorkSourceId.make("33333333-3333-4333-8333-333333333333"),
  kind: "markdown",
  label: "Plans",
  identity: ".foredeck/plans",
  version: 1,
};
const issues: HandoffBackend.HandoffSource = {
  sourceId: WorkSourceId.make("22222222-2222-4222-8222-222222222222"),
  kind: "github",
  label: "Issues",
  identity: "github.com/owner/alpha",
  version: 1,
};
const tickets: HandoffBackend.HandoffSource = {
  sourceId: WorkSourceId.make("44444444-4444-4444-8444-444444444444"),
  kind: "jira",
  label: "Tickets",
  identity: "acme.atlassian.net/ALPHA",
  version: 1,
};

/**
 * A thread's MCP caller, as `readCaller` builds it: only its scope, its limits and the run its
 * thread is in (`run`, none by default) are read here.
 */
const callerFor = (
  threadId: string,
  options: {
    readonly plan?: boolean;
    readonly readOnlyClient?: boolean;
    readonly run?: string;
  } = {},
): Caller => ({
  scope: {
    environmentId: EnvironmentId.make("environment"),
    capabilities: new Set(["orchestration"]),
    issuedAt: 0,
    requestNamespace: "test",
    thread: {
      threadId: ThreadId.make(threadId),
      providerSessionId: "session",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: options.readOnlyClient
      ? { sessionId: "client", label: "Outside client", access: "read-only" }
      : undefined,
  },
  threads: {
    getThreadRecords: () =>
      Effect.succeed({
        runs: options.run === undefined ? [] : [{ id: options.run, ordinal: 1, status: "running" }],
      }),
  } as unknown as Caller["threads"],
  caller: undefined,
  limits: { runtimeMode: "full-access", interactionMode: options.plan ? "plan" : "default" },
});
const assistant = callerFor("fd-assistant-owner");

const input = (overrides: Partial<WorkCapture.CaptureInput> = {}): WorkCapture.CaptureInput => ({
  caller: assistant,
  projectId: alpha,
  ideaId: "export",
  kind: "single",
  ...overrides,
});

/** The owner capturing for themselves, the one path that still captures a parent. */
const asOwner = (overrides: Partial<WorkCapture.CaptureInput> = {}) => {
  const { caller: _caller, ...rest } = input(overrides);
  return {
    ...rest,
    owner: {
      sessionId: AuthSessionId.make("owner-session"),
      scopes: [],
      current: Effect.succeed([]),
    } satisfies HandoffBackend.HandoffOwner,
  };
};

const agreed: BriefPatch = {
  goal: "Add the export button\nIt belongs in the toolbar.",
  acceptanceCriteria: ["Exports CSV", "Has a test"],
  constraints: ["No new dependencies"],
  decisions: ["Use the toolbar"],
  executionAuthorized: true,
};
const revise = (patch: BriefPatch, ideaId = "export") =>
  Effect.flatMap(PortfolioStore.PortfolioStore, (store) =>
    store.reviseBrief({ projectId: alpha, ideaId, patch }),
  );
const briefOf = (ideaId = "export") =>
  Effect.flatMap(PortfolioStore.PortfolioStore, (store) => store.getBrief(alpha, ideaId)).pipe(
    Effect.map(Option.getOrThrow),
  );
const revisionsOf = (ideaId = "export") =>
  Effect.flatMap(PortfolioStore.PortfolioStore, (store) => store.listRevisions(alpha, ideaId));

interface FakeItem {
  readonly ref: HandoffBackend.HandoffItemRef;
  readonly key: string;
  title: string;
  body: string;
  status: HandoffBackend.HandoffItem["status"];
  revision: number;
}

/**
 * Work as the backend shows it, held in memory. Hooks run inside a create or update, before or
 * after the item changes: a hook that fails after the change models a source that stored the
 * write but answered with an error.
 */
const makeWork = (sources: ReadonlyArray<HandoffBackend.HandoffSource>) => {
  const items: Array<FakeItem> = [];
  const calls = {
    create: 0,
    read: 0,
    update: [] as Array<{ readonly expectedRevision: string }>,
  };
  const state = {
    sources,
    beforeCreate: undefined as Effect.Effect<void, HandoffBackend.HandoffBackendError> | undefined,
    afterCreate: undefined as Effect.Effect<void, HandoffBackend.HandoffBackendError> | undefined,
    beforeUpdate: undefined as Effect.Effect<void, HandoffBackend.HandoffBackendError> | undefined,
    afterUpdate: undefined as Effect.Effect<void, HandoffBackend.HandoffBackendError> | undefined,
    readFails: false,
    findFails: false,
    /** Whether a marker lookup reports that a miss proves absence. */
    complete: true,
    /** Items a marker lookup does not see yet, as a tracker's search index lags. */
    unindexed: new Set<string>(),
  };
  const unavailable = (operation: HandoffBackend.HandoffBackendError["operation"]) =>
    new HandoffBackend.HandoffBackendError({ operation, reason: "unavailable" });
  /** What a source's fingerprint does: tell apart two items that say different things. */
  const fingerprint = (content: { readonly title: string; readonly body: string }) =>
    JSON.stringify([content.title, content.body]);
  const view = (item: FakeItem): HandoffBackend.HandoffItem => ({
    ref: item.ref,
    key: item.key,
    url: null,
    title: item.title,
    status: item.status,
    revision: String(item.revision),
    invalid: false,
    body: item.body,
    fingerprint: fingerprint(item),
    notes: "",
  });
  const find = (ref: HandoffBackend.HandoffItemRef) =>
    items.find((item) => item.ref.sourceId === ref.sourceId && item.ref.itemId === ref.itemId);
  const add = (sourceId: WorkSourceId, title: string, body: string) => {
    const itemId = WorkItemId.make(`T-${items.length + 1}`);
    const item: FakeItem = {
      ref: { sourceId, itemId },
      key: itemId,
      title,
      body,
      status: "todo",
      revision: 1,
    };
    items.push(item);
    return item;
  };
  const backend: Backend = {
    sources: () => Effect.sync(() => state.sources),
    summaries: () => Effect.succeed([]),
    releaseHeld: () => Effect.void,
    read: (ref) =>
      Effect.suspend(() => {
        calls.read += 1;
        if (state.readFails) return Effect.fail(unavailable("read"));
        const item = find(ref);
        return item === undefined
          ? Effect.fail(
              new HandoffBackend.HandoffBackendError({ operation: "read", reason: "not_found" }),
            )
          : Effect.succeed(view(item));
      }),
    fingerprint,
    findByMarker: ({ sourceId, marker }) =>
      Effect.suspend(() =>
        state.findFails
          ? Effect.fail(unavailable("find"))
          : Effect.succeed({
              items: items
                .filter(
                  (item) =>
                    item.ref.sourceId === sourceId &&
                    item.body.includes(marker) &&
                    !state.unindexed.has(item.ref.itemId),
                )
                .map(view),
              complete: state.complete,
            }),
      ),
    writer: () =>
      Effect.succeed({ id: "thread:fd-assistant-owner", grants: [], label: "the assistant" }),
    create: (_writer, { sourceId, title, body }) =>
      Effect.gen(function* () {
        calls.create += 1;
        if (state.beforeCreate !== undefined) yield* state.beforeCreate;
        const item = add(sourceId, title, body);
        if (state.afterCreate !== undefined) yield* state.afterCreate;
        return { ref: item.ref, key: item.key, url: null };
      }),
    update: (_writer, { ref, expectedRevision, title, body }) =>
      Effect.gen(function* () {
        const item = find(ref);
        if (item === undefined) return yield* unavailable("update");
        if (String(item.revision) !== expectedRevision) {
          return yield* new HandoffBackend.HandoffBackendError({
            operation: "update",
            reason: "stale",
          });
        }
        calls.update.push({ expectedRevision });
        if (state.beforeUpdate !== undefined) yield* state.beforeUpdate;
        item.title = title;
        item.body = body;
        item.revision += 1;
        if (state.afterUpdate !== undefined) yield* state.afterUpdate;
      }),
  };
  return { items, calls, state, backend, add, unavailable };
};

/**
 * Holds a source write until the server's shutdown interrupts its writer, signalling `cut` then.
 * Only the wait itself can be interrupted: the write goes on, as a source that already took the
 * request finishes it.
 */
const untilShutdown = (entered: Deferred.Deferred<void>, cut: Deferred.Deferred<void>) =>
  Deferred.succeed(entered, undefined).pipe(
    Effect.andThen(Effect.exit(Effect.interruptible(Effect.never))),
    Effect.andThen(Deferred.succeed(cut, undefined)),
    Effect.asVoid,
  );

const fakeBackend = (work: ReturnType<typeof makeWork>) =>
  Layer.succeed(HandoffBackend.HandoffBackend, work.backend);

/** The real bridge over a Work service any call of which fails the test. */
const bridgeOverNoWork = AssistantHandoff.layerBackend.pipe(
  Layer.provide(Layer.mock(WorkService.WorkService)({})),
);

/**
 * One instance of the capture service over the test's database, in a scope of its own: closing
 * it is the server stopping, and a new instance is the next process. Each is built with a memo
 * map of its own, as the harness builds a server, so no instance is shared.
 */
const instance = (backend: Layer.Layer<never>) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithMemoMap(
      WorkCapture.layer.pipe(Layer.provide(backend)),
      Layer.makeMemoMapUnsafe(),
      scope,
    );
    return {
      service: Context.get(context, WorkCapture.WorkCapture),
      close: Scope.close(scope, Exit.void),
    };
  });

const captureOf = (ideaId = "export") =>
  Effect.flatMap(WorkCaptureStore.WorkCaptureStore, (store) => store.get(alpha, ideaId)).pipe(
    Effect.map(Option.getOrNull),
  );
const eventsOf = (captureId: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly event: string; readonly detail: string | null }>`
      SELECT event, detail FROM fd_assistant_capture_events
      WHERE capture_id = ${captureId} ORDER BY sequence
    `,
  ).pipe(Effect.map((rows) => rows.map(({ event }) => event)));
const countOf = (table: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly count: number }>`SELECT COUNT(*) AS count FROM ${sql(table)}`,
  ).pipe(Effect.map((rows) => rows[0]?.count ?? 0));

/** Everything a dispatch, a claim or a delivery would leave behind. */
const EXECUTION_TABLES = [
  "fd_assistant_assignments",
  "fd_assistant_dispatches",
  "fd_assistant_queue_positions",
  "fd_assistant_factory_links",
  "fd_assistant_managed_roots",
  "fd_assistant_slots",
  "fd_assistant_admissions",
  "fd_assistant_admission_demands",
];

const marker = (captureId: string) => `Captured by the Foredeck project assistant as ${captureId}.`;

const withDatabase = <A, E>(
  body: Effect.Effect<
    A,
    E,
    PortfolioStore.PortfolioStore | WorkCaptureStore.WorkCaptureStore | SqlClient.SqlClient
  >,
) =>
  body.pipe(
    Effect.provide(ProjectAssistant.layerPersistence.pipe(Layer.provideMerge(Sqlite.layerMemory))),
  );

describe("capturing an idea as a Work item", () => {
  it.effect("creates one marker-first item from the brief and clears execution authorization", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise(agreed);
        const authorizedRevision = (yield* briefOf()).revision;

        const result = yield* service.capture(input());
        assert.strictEqual(result.outcome, "created");
        assert.strictEqual(result.kind, "single");
        assert.isTrue(result.verified);
        assert.isFalse(result.executionAuthorized);
        assert.strictEqual(work.calls.create, 1);
        assert.strictEqual(work.items.length, 1);
        const [item] = work.items;
        assert.strictEqual(item?.title, "Add the export button");
        assert.deepStrictEqual(result.item, {
          sourceId: tasks.sourceId,
          itemId: item!.ref.itemId,
          key: item!.key,
          url: null,
        });
        assert.isTrue(result.captureId.startsWith("cap-"));
        assert.strictEqual(
          item?.body,
          [
            marker(result.captureId),
            "## Goal\n\nAdd the export button\nIt belongs in the toolbar.",
            "## Acceptance criteria\n\n1. Exports CSV\n2. Has a test",
            "## Constraints\n\n- No new dependencies",
            "## Decisions\n\n- Use the toolbar",
            "## Open questions\n\n(none recorded)",
          ].join("\n\n"),
        );

        // Nothing runs: no thread, assignment, queue row or delivery.
        for (const table of EXECUTION_TABLES) assert.strictEqual(yield* countOf(table), 0, table);

        // Authorization stays off, cleared with a recorded revision.
        const brief = yield* briefOf();
        assert.isFalse(brief.executionAuthorized);
        assert.strictEqual(brief.revision, authorizedRevision + 1);
        const cleared = (yield* revisionsOf()).at(-1);
        assert.deepStrictEqual(cleared?.changes, [
          { field: "executionAuthorized", previous: true, next: false },
        ]);
        assert.include(cleared?.reason ?? "", item!.key);

        const stored = yield* captureOf();
        assert.strictEqual(stored?.state, "captured");
        assert.strictEqual(stored?.itemId, item?.ref.itemId);
        assert.strictEqual(stored?.itemFingerprint, JSON.stringify([item?.title, item?.body]));
        assert.deepStrictEqual(yield* eventsOf(result.captureId), ["claimed", "created"]);

        // The same brief again writes nothing and leaves authorization alone.
        yield* revise({ executionAuthorized: true });
        const again = yield* service.capture(input());
        assert.strictEqual(again.outcome, "unchanged");
        assert.isTrue(again.executionAuthorized);
        assert.strictEqual(work.calls.create, 1);
        assert.deepStrictEqual(work.calls.update, []);
        assert.isTrue((yield* briefOf()).executionAuthorized);
      }),
    ),
  );

  it.effect("records no revision when the brief was not authorized", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise({ ...agreed, executionAuthorized: false });
        const before = (yield* revisionsOf()).length;
        const result = yield* service.capture(input());
        assert.strictEqual(result.outcome, "created");
        assert.isFalse(result.executionAuthorized);
        assert.strictEqual((yield* revisionsOf()).length, before);
      }),
    ),
  );
});

describe("the run that captured an idea", () => {
  const holdsOf = (ideaId = "export") =>
    Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql<{ readonly run_id: string }>`
        SELECT run_id FROM fd_assistant_authorization_holds
        WHERE project_id = ${alpha} AND idea_id = ${ideaId}
      `,
    ).pipe(Effect.map((rows) => rows.map((row) => row.run_id)));

  it.effect("is held from authorizing only by a capture that withdrew the authorization", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise(agreed);
        const inRun = (run: string) => input({ caller: callerFor("fd-assistant-owner", { run }) });

        assert.strictEqual((yield* service.capture(inRun("run-1"))).outcome, "created");
        assert.deepStrictEqual(yield* holdsOf(), ["run-1"]);

        // Writing nothing withdraws nothing, so the hold stays with the run that withdrew it.
        yield* revise({ executionAuthorized: true });
        assert.strictEqual((yield* service.capture(inRun("run-2"))).outcome, "unchanged");
        assert.deepStrictEqual(yield* holdsOf(), ["run-1"]);

        yield* revise({ goal: "Add the export menu" });
        assert.strictEqual((yield* service.capture(inRun("run-3"))).outcome, "updated");
        assert.deepStrictEqual(yield* holdsOf(), ["run-3"]);
      }),
    ),
  );
});

describe("an item's title", () => {
  const criteria = ["Exports CSV"];

  it.effect.each([
    {
      name: "a long single line",
      goal: `${"Export every report to the finance team ".repeat(10)}today`,
      ends: "team…",
    },
    {
      name: "a long first line of several",
      goal: `${"Export every report to the finance team ".repeat(10)}\nThe toolbar gets it.`,
      ends: "team…",
    },
    { name: "one long astral word", goal: "\u{1F680}".repeat(100), ends: "…" },
  ])("is short for $name, whose whole goal stays in the body", ({ goal, ends }) =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise({ goal, acceptanceCriteria: criteria });
        yield* service.capture(input());
        const [item] = work.items;
        assert.isAtMost(item!.title.length, 80);
        assert.isTrue(item!.title.endsWith(ends));
        const last = item!.title.charCodeAt(item!.title.length - 2);
        assert.isFalse(last >= 0xd800 && last <= 0xdbff);
        assert.include(item!.body, `## Goal\n\n${goal.trim()}`);
        assert.include(item!.body, "1. Exports CSV");
      }),
    ),
  );

  it.effect("is the one the brief names, and notes never reach the item", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise({
          title: "CSV export",
          goal: "Add the export button",
          acceptanceCriteria: criteria,
          conversationNotes: ["Only discuss for now, do not implement."],
        });
        yield* service.capture(input());
        const [item] = work.items;
        assert.strictEqual(item!.title, "CSV export");
        assert.notInclude(item!.body, "Only discuss");
      }),
    ),
  );

  it.effect("stays as an existing item has it, moving neither fingerprint nor authorization", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        const goal = "x ".repeat(249).concat("end");
        const brief = yield* revise({ goal, acceptanceCriteria: criteria });
        // As an earlier build captured it: its title the goal's first 500 characters.
        const created = yield* service.capture(input());
        const stored = (yield* captureOf())!;
        const legacyTitle = goal.slice(0, 498);
        const [item] = work.items;
        item!.title = legacyTitle;
        const print = JSON.stringify([legacyTitle, item!.body]);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE fd_assistant_work_captures
          SET content_hash = ${print}, item_fingerprint = ${print}
          WHERE capture_id = ${stored.captureId}`;
        yield* revise({ executionAuthorized: true });
        const authorized = yield* briefOf();
        assert.strictEqual(created.kind, "single");
        assert.strictEqual(brief.goal, goal);

        const again = yield* service.capture(input());
        assert.strictEqual(again.outcome, "unchanged");
        assert.isTrue(again.executionAuthorized);
        assert.strictEqual(item!.title, legacyTitle);
        assert.deepStrictEqual(work.calls.update, []);
        const after = yield* briefOf();
        assert.strictEqual(after.revision, authorized.revision);
        assert.isTrue(after.executionAuthorized);
        assert.strictEqual((yield* captureOf())?.itemFingerprint, print);

        // A later goal keeps that title; the item says the new goal under it, as a change of what
        // it says needs reviewing again.
        yield* revise({ goal: `${goal} more`, executionAuthorized: true });
        const updated = yield* service.capture(input());
        assert.strictEqual(updated.outcome, "updated");
        assert.strictEqual(item!.title, legacyTitle);
        assert.include(item!.body, "more");
        assert.isFalse((yield* briefOf()).executionAuthorized);
      }),
    ),
  );

  it.effect("moves once the owner edits it, which needs authorizing again", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise({ goal: "Add the export button", acceptanceCriteria: criteria });
        yield* service.capture(input());
        yield* revise({ executionAuthorized: true });
        const [item] = work.items;
        assert.strictEqual(item!.title, "Add the export button");

        yield* revise({ title: "CSV export" });
        assert.isFalse((yield* briefOf()).executionAuthorized);
        yield* revise({ executionAuthorized: true });
        const updated = yield* service.capture(input());
        assert.strictEqual(updated.outcome, "updated");
        assert.strictEqual(item!.title, "CSV export");
      }),
    ),
  );

  /** An item captured one way, and the edit that leaves it saying just what it says. */
  const TITLE_ONLY = [
    { name: "naming the title it already has", first: {}, edit: "Add the export button" },
    { name: "clearing the title it was captured under", first: { title: "CSV export" }, edit: "" },
  ];

  it.effect.each(TITLE_ONLY)("records $name, writing nothing to Work", ({ first, edit }) =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise({ ...first, goal: "Add the export button", acceptanceCriteria: criteria });
        const created = yield* service.capture(input());
        const before = (yield* captureOf())!;
        const [item] = work.items;
        const titled = item!.title;

        const edited = yield* revise({ title: edit });
        assert.notStrictEqual(briefScopeHash(edited), before.scopeHash);

        const again = yield* service.capture(input());
        assert.strictEqual(again.outcome, "unchanged");
        assert.isFalse(again.executionAuthorized);
        assert.deepStrictEqual(work.calls.update, []);
        assert.strictEqual(item!.title, titled);
        assert.strictEqual(item!.revision, 1);
        const after = (yield* captureOf())!;
        assert.strictEqual(after.scopeHash, briefScopeHash(edited));
        assert.strictEqual(after.briefRevision, edited.revision);
        assert.strictEqual(after.itemFingerprint, before.itemFingerprint);
        assert.strictEqual(after.contentHash, before.contentHash);

        // Repeating it finds nothing left to record.
        const events = yield* eventsOf(created.captureId);
        assert.strictEqual((yield* service.capture(input())).outcome, "unchanged");
        assert.deepStrictEqual(yield* eventsOf(created.captureId), events);
      }),
    ),
  );

  it.effect.each(TITLE_ONLY)(
    "keeps an authorization given after $name, there being nothing new to review",
    ({ first, edit }) =>
      withDatabase(
        Effect.gen(function* () {
          const work = makeWork([tasks]);
          const { service } = yield* instance(fakeBackend(work));
          yield* revise({ ...first, goal: "Add the export button", acceptanceCriteria: criteria });
          yield* service.capture(input());
          assert.isFalse((yield* revise({ title: edit })).executionAuthorized);
          const authorized = yield* revise({ executionAuthorized: true });

          const again = yield* service.capture(input());
          assert.strictEqual(again.outcome, "unchanged");
          assert.isTrue(again.executionAuthorized);
          const after = yield* briefOf();
          assert.strictEqual(after.revision, authorized.revision);
          assert.isTrue(after.executionAuthorized);
          assert.strictEqual((yield* captureOf())?.scopeHash, briefScopeHash(after));
        }),
      ),
  );

  it.effect.each(TITLE_ONLY)(
    "records $name along with another kind of delivery, which needs authorizing again",
    ({ first, edit }) =>
      withDatabase(
        Effect.gen(function* () {
          const work = makeWork([tasks]);
          const { service } = yield* instance(fakeBackend(work));
          yield* revise({ ...first, goal: "Add the export button", acceptanceCriteria: criteria });
          yield* service.capture(input());
          yield* revise({ title: edit });
          yield* revise({ executionAuthorized: true });

          const parent = yield* service.captureAsOwner(asOwner({ kind: "parent" }));
          assert.strictEqual(parent.outcome, "updated");
          assert.strictEqual(parent.kind, "parent");
          assert.isFalse(parent.executionAuthorized);
          assert.deepStrictEqual(work.calls.update, []);
          const after = yield* briefOf();
          assert.isFalse(after.executionAuthorized);
          assert.strictEqual((yield* captureOf())?.scopeHash, briefScopeHash(after));
        }),
      ),
  );

  it.effect("goes back to the brief's own when an edited item is overwritten", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise({ goal: "Add the export button", acceptanceCriteria: criteria });
        yield* service.capture(input());
        const [item] = work.items;
        item!.title = "Someone renamed this in Work";
        const refused = yield* Effect.flip(service.capture(input()));
        assert.strictEqual(refused._tag, "WorkCaptureRefused");
        yield* service.capture(input({ overwrite: true }));
        assert.strictEqual(item!.title, "Add the export button");
      }),
    ),
  );
});

describe("refusals before any write", () => {
  /** Fails the capture and checks nothing was written anywhere. */
  const refusedWith = <A>(
    reason: WorkCapture.WorkCaptureRefused["reason"],
    work: ReturnType<typeof makeWork>,
    attempt: Effect.Effect<A, WorkCapture.WorkCaptureError>,
  ) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(attempt);
      assert.strictEqual(error._tag, "WorkCaptureRefused");
      assert.strictEqual(error._tag === "WorkCaptureRefused" ? error.reason : undefined, reason);
      assert.strictEqual(work.calls.create, 0);
      assert.deepStrictEqual(work.calls.update, []);
      assert.isNull(yield* captureOf());
      assert.strictEqual(yield* countOf("fd_assistant_capture_events"), 0);
      return error;
    });

  it.effect("refuses callers that are not the assistant or may only read", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        yield* revise(agreed);
        const fake = yield* instance(fakeBackend(work));
        yield* refusedWith(
          "not_assistant",
          work,
          fake.service.capture(input({ caller: callerFor("thread-ordinary") })),
        );
        yield* refusedWith(
          "not_assistant",
          work,
          fake.service.abandon({
            caller: callerFor("thread-ordinary"),
            projectId: alpha,
            ideaId: "export",
          }),
        );
        // The real bridge decides who may write, as Work does for every agent.
        const bridged = yield* instance(bridgeOverNoWork);
        yield* refusedWith(
          "read_only",
          work,
          bridged.service.capture(
            input({ caller: callerFor("fd-assistant-owner", { plan: true }) }),
          ),
        );
        yield* refusedWith(
          "read_only",
          work,
          bridged.service.capture(
            input({ caller: callerFor("fd-assistant-owner", { readOnlyClient: true }) }),
          ),
        );
      }),
    ),
  );

  it.effect("refuses a brief without a goal or acceptance criteria", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* refusedWith("incomplete_brief", work, service.capture(input()));
        yield* revise({ acceptanceCriteria: ["Exports CSV"] }, "no-goal");
        yield* refusedWith("incomplete_brief", work, service.capture(input({ ideaId: "no-goal" })));
        yield* revise({ goal: "Add the export button" }, "no-criteria");
        yield* refusedWith(
          "incomplete_brief",
          work,
          service.capture(input({ ideaId: "no-criteria" })),
        );
      }),
    ),
  );

  it.effect("names the prerequisite or the sources instead of choosing one", () =>
    withDatabase(
      Effect.gen(function* () {
        yield* revise(agreed);
        const none = makeWork([]);
        const empty = yield* instance(fakeBackend(none));
        const prerequisite = yield* refusedWith("no_sources", none, empty.service.capture(input()));
        assert.include(prerequisite.message, "Project settings → Work sources");

        const several = makeWork([tasks, issues]);
        const many = yield* instance(fakeBackend(several));
        const listed = yield* refusedWith(
          "several_sources",
          several,
          many.service.capture(input()),
        );
        assert.include(listed.message, `${tasks.sourceId} (markdown, Tasks)`);
        assert.include(listed.message, `${issues.sourceId} (github, Issues)`);
        yield* refusedWith(
          "unknown_source",
          several,
          many.service.capture(input({ sourceId: plans.sourceId })),
        );
      }),
    ),
  );

  it.effect("refuses a parent on any source, naming Break down, and captures a single", () =>
    withDatabase(
      Effect.gen(function* () {
        yield* revise(agreed);
        const markdown = makeWork([tasks]);
        const onMarkdown = yield* instance(fakeBackend(markdown));
        const refusal = yield* refusedWith(
          "parent_retired",
          markdown,
          onMarkdown.service.capture(input({ kind: "parent" })),
        );
        assert.include(refusal.message, "Factory no longer starts a parent delivery");
        assert.include(refusal.message, "Break down in Work");
        assert.include(refusal.message, "Capture it as single");

        const github = makeWork([issues, tasks]);
        const onGithub = yield* instance(fakeBackend(github));
        yield* refusedWith(
          "parent_retired",
          github,
          onGithub.service.capture(input({ kind: "parent", sourceId: issues.sourceId })),
        );
        const jira = makeWork([tickets]);
        const onJira = yield* instance(fakeBackend(jira));
        yield* refusedWith(
          "parent_retired",
          jira,
          onJira.service.capture(input({ kind: "parent" })),
        );

        const single = yield* onMarkdown.service.capture(input());
        assert.strictEqual(single.outcome, "created");
        assert.strictEqual(single.kind, "single");
        assert.strictEqual(markdown.calls.create, 1);
      }),
    ),
  );
});

describe("one writer per idea", () => {
  it.effect("two callers behind a held create cause one create and get the same item", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise(agreed);
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        work.state.afterCreate = Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        );

        const first = yield* service.capture(input()).pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        const second = yield* service
          .capture(input({ caller: callerFor("fd-assistant-second") }))
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.succeed(release, undefined);

        const [one, two] = [yield* Fiber.join(first), yield* Fiber.join(second)];
        // The second joined the first's writer: it reports that writer's create.
        assert.deepStrictEqual(two, one);
        assert.strictEqual(one.outcome, "created");
        assert.strictEqual(work.calls.create, 1);
        assert.strictEqual(work.items.length, 1);
      }),
    ),
  );

  it.effect("an interrupted caller leaves the writer running, and a later caller joins it", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise(agreed);
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        work.state.afterCreate = Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        );

        const gone = yield* service.capture(input()).pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        yield* Fiber.interrupt(gone);
        assert.strictEqual((yield* captureOf())?.state, "pending");

        const later = yield* service
          .capture(input())
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.succeed(release, undefined);
        const result = yield* Fiber.join(later);
        assert.strictEqual(result.outcome, "created");
        assert.strictEqual(work.calls.create, 1);
        assert.strictEqual((yield* captureOf())?.state, "captured");
      }),
    ),
  );
});

describe("recovery", () => {
  it.effect("records an item whose record failed, without creating a second", () =>
    withDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise(agreed);
        yield* sql`CREATE TRIGGER refuse_created BEFORE INSERT ON fd_assistant_capture_events
          WHEN NEW.event = 'created' BEGIN SELECT RAISE(ABORT, 'injected'); END`;
        const failed = yield* Effect.flip(service.capture(input()));
        assert.strictEqual(failed._tag, "WorkCaptureFailed");
        assert.strictEqual(
          failed._tag === "WorkCaptureFailed" ? failed.stage : undefined,
          "record",
        );
        assert.strictEqual(work.items.length, 1);
        // Nothing of the record committed: still claimed, still authorized.
        assert.strictEqual((yield* captureOf())?.state, "pending");
        assert.isTrue((yield* briefOf()).executionAuthorized);
        yield* sql`DROP TRIGGER refuse_created`;

        const retried = yield* service.capture(input());
        assert.strictEqual(retried.outcome, "created");
        assert.strictEqual(retried.item.itemId, work.items[0]?.ref.itemId);
        assert.strictEqual(work.calls.create, 1);
        assert.isFalse((yield* briefOf()).executionAuthorized);
      }),
    ),
  );

  it.effect(
    "after a mid-capture close, the next instance adopts the one item with the marker",
    () =>
      withDatabase(
        Effect.gen(function* () {
          const work = makeWork([tasks]);
          yield* revise(agreed);
          const first = yield* instance(fakeBackend(work));
          const entered = yield* Deferred.make<void>();
          const shutdown = yield* Deferred.make<void>();
          work.state.afterCreate = untilShutdown(entered, shutdown);
          const caller = yield* first.service.capture(input()).pipe(Effect.exit, Effect.forkChild);
          yield* Deferred.await(entered);
          const readsBefore = work.calls.read;

          // The shutdown arrives during the source write: the write and its read-back finish, and
          // only then is the writer cut, before it records anything.
          yield* first.close;
          assert.isTrue(yield* Deferred.isDone(shutdown));
          assert.strictEqual(work.calls.read, readsBefore + 1);
          const exit = yield* Fiber.join(caller);
          assert.isTrue(Exit.isFailure(exit));
          if (Exit.isFailure(exit)) assert.include(String(exit.cause), "WorkCaptureFailed");
          const claimed = yield* captureOf();
          assert.strictEqual(claimed?.state, "pending");
          assert.strictEqual(work.items.length, 1);
          work.state.afterCreate = undefined;

          const next = yield* instance(fakeBackend(work));
          const result = yield* next.service.capture(input());
          assert.strictEqual(result.outcome, "recovered");
          assert.strictEqual(result.captureId, claimed?.captureId);
          assert.strictEqual(result.item.itemId, work.items[0]?.ref.itemId);
          assert.strictEqual(work.calls.create, 1);
          assert.deepStrictEqual(yield* eventsOf(result.captureId), ["claimed", "recovered"]);
          assert.isFalse((yield* briefOf()).executionAuthorized);
        }),
      ),
  );

  it.effect("adopts one Markdown match only from a listing that shows it is the only one", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        yield* revise(agreed);
        const first = yield* instance(fakeBackend(work));
        work.state.beforeCreate = Effect.fail(work.unavailable("create"));
        const failed = yield* Effect.flip(first.service.capture(input()));
        assert.strictEqual(failed._tag, "WorkCaptureUncertain");
        work.state.beforeCreate = undefined;
        yield* first.close;
        const captureId = (yield* captureOf())!.captureId;
        const copy = work.add(
          tasks.sourceId,
          "Add the export button",
          `${marker(captureId)}\n\nA copy the claim's write may have left.`,
        );

        // A stale listing, or one with a file Work cannot read, could hide a second copy.
        work.state.complete = false;
        const next = yield* instance(fakeBackend(work));
        const incomplete = yield* Effect.flip(next.service.capture(input()));
        assert.strictEqual(incomplete._tag, "WorkCaptureUncertain");
        assert.strictEqual(
          incomplete._tag === "WorkCaptureUncertain" ? incomplete.uncertainty : undefined,
          "incomplete",
        );
        const stillUncertain = yield* captureOf();
        assert.strictEqual(stillUncertain?.state, "uncertain");
        assert.isNull(stillUncertain?.itemId);
        assert.deepStrictEqual(yield* eventsOf(captureId), ["claimed", "create_uncertain"]);

        // Read whole, it is the only one: adopted, and since it is not what the claim wrote, not
        // confirmed until someone decides what it should say.
        work.state.complete = true;
        const unconfirmed = yield* Effect.flip(next.service.capture(input()));
        assert.strictEqual(
          unconfirmed._tag === "WorkCaptureRefused" ? unconfirmed.reason : unconfirmed._tag,
          "item_unconfirmed",
        );
        const adopted = yield* captureOf();
        assert.strictEqual(adopted?.state, "captured");
        assert.strictEqual(adopted?.itemId, copy.ref.itemId);
        assert.isNull(adopted?.itemFingerprint);
        assert.strictEqual(work.calls.create, 1);
        assert.deepStrictEqual(work.calls.update, []);
      }),
    ),
  );

  it.effect("an adopted item edited after the claim's write is never rewritten uninvited", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        yield* revise(agreed);
        const first = yield* instance(fakeBackend(work));
        const entered = yield* Deferred.make<void>();
        const shutdown = yield* Deferred.make<void>();
        work.state.afterCreate = untilShutdown(entered, shutdown);
        yield* first.service.capture(input()).pipe(Effect.exit, Effect.forkChild);
        yield* Deferred.await(entered);
        yield* first.close;
        work.state.afterCreate = undefined;
        const [item] = work.items;
        item!.body = `${item!.body}\n\nThe owner's addition.`;
        item!.revision += 1;
        yield* revise({ constraints: ["No new dependencies", "Keep it small"] });

        const next = yield* instance(fakeBackend(work));
        const refusedAdoption = yield* Effect.flip(next.service.capture(input()));
        assert.strictEqual(
          refusedAdoption._tag === "WorkCaptureRefused" ? refusedAdoption.reason : undefined,
          "item_unconfirmed",
        );
        assert.strictEqual((yield* captureOf())?.itemId, item!.ref.itemId);
        assert.deepStrictEqual(work.calls.update, []);
        assert.include(item!.body, "The owner's addition.");
        assert.strictEqual(
          (yield* next.service.capture(input({ overwrite: true }))).outcome,
          "updated",
        );
        assert.notInclude(item!.body, "The owner's addition.");
      }),
    ),
  );

  it.effect("an adopted item that says what the claim wrote is brought up to date", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        yield* revise(agreed);
        const first = yield* instance(fakeBackend(work));
        const entered = yield* Deferred.make<void>();
        const shutdown = yield* Deferred.make<void>();
        work.state.afterCreate = untilShutdown(entered, shutdown);
        yield* first.service.capture(input()).pipe(Effect.exit, Effect.forkChild);
        yield* Deferred.await(entered);
        yield* first.close;
        work.state.afterCreate = undefined;
        yield* revise({ constraints: ["No new dependencies", "Keep it small"] });

        const next = yield* instance(fakeBackend(work));
        const result = yield* next.service.capture(input());
        assert.strictEqual(result.outcome, "updated");
        assert.isTrue(result.verified);
        assert.deepStrictEqual(work.calls.update, [{ expectedRevision: "1" }]);
        assert.include(work.items[0]!.body, "- Keep it small");
        assert.deepStrictEqual(yield* eventsOf(result.captureId), [
          "claimed",
          "recovered",
          "updated",
        ]);
      }),
    ),
  );

  it.effect(
    "after a close with no item, a complete Markdown listing creates once with the marker",
    () =>
      withDatabase(
        Effect.gen(function* () {
          const work = makeWork([tasks]);
          yield* revise(agreed);
          const first = yield* instance(fakeBackend(work));
          const entered = yield* Deferred.make<void>();
          const shutdown = yield* Deferred.make<void>();
          // The shutdown arrives before the source took the write, which then never lands.
          work.state.beforeCreate = untilShutdown(entered, shutdown).pipe(
            Effect.andThen(Effect.fail(work.unavailable("create"))),
          );
          yield* first.service.capture(input()).pipe(Effect.exit, Effect.forkChild);
          yield* Deferred.await(entered);
          yield* first.close;
          assert.isTrue(yield* Deferred.isDone(shutdown));
          const claimed = yield* captureOf();
          assert.strictEqual(claimed?.state, "pending");
          assert.strictEqual(work.items.length, 0);
          work.state.beforeCreate = undefined;

          const next = yield* instance(fakeBackend(work));
          const result = yield* next.service.capture(input());
          assert.strictEqual(result.outcome, "created");
          assert.strictEqual(result.captureId, claimed?.captureId);
          assert.strictEqual(work.items.length, 1);
          assert.isTrue(work.items[0]!.body.startsWith(marker(claimed!.captureId)));
          assert.deepStrictEqual(yield* eventsOf(result.captureId), [
            "claimed",
            "claimed",
            "created",
          ]);

          // A later instance finds it recorded and creates nothing.
          const third = yield* instance(fakeBackend(work));
          assert.strictEqual((yield* third.service.capture(input())).outcome, "unchanged");
          assert.strictEqual(work.items.length, 1);
        }),
      ),
  );

  it.effect(
    "an incomplete or stale listing, a failed lookup or two matches leave it uncertain",
    () =>
      withDatabase(
        Effect.gen(function* () {
          const work = makeWork([tasks]);
          yield* revise(agreed);
          const { service } = yield* instance(fakeBackend(work));
          work.state.beforeCreate = Effect.fail(work.unavailable("create"));
          const unconfirmed = yield* Effect.flip(service.capture(input()));
          assert.strictEqual(unconfirmed._tag, "WorkCaptureUncertain");
          const stored = yield* captureOf();
          assert.strictEqual(stored?.state, "uncertain");
          const captureId = stored!.captureId;
          work.state.beforeCreate = undefined;

          const expectUncertain = (uncertainty: WorkCapture.WorkCaptureUncertain["uncertainty"]) =>
            Effect.gen(function* () {
              const error = yield* Effect.flip(service.capture(input()));
              assert.strictEqual(error._tag, "WorkCaptureUncertain");
              if (error._tag === "WorkCaptureUncertain") {
                assert.strictEqual(error.uncertainty, uncertainty);
                assert.isFalse(error.tracker);
              }
              assert.strictEqual((yield* captureOf())?.state, "uncertain");
            });

          // A listing that is stale or lists a file Work cannot read proves nothing absent.
          work.state.complete = false;
          yield* expectUncertain("incomplete");
          work.state.complete = true;
          work.state.findFails = true;
          yield* expectUncertain("incomplete");
          work.state.findFails = false;
          assert.strictEqual(work.calls.create, 1);

          // Two items carry the marker: neither is taken.
          work.add(tasks.sourceId, "Export", `${marker(captureId)}\n\nOne copy.`);
          work.add(tasks.sourceId, "Export", `${marker(captureId)}\n\nAnother copy.`);
          yield* expectUncertain("ambiguous");
          assert.strictEqual(work.calls.create, 1);
          assert.strictEqual(work.items.length, 2);
          // An item that only mentions the marker is not the capture's: a complete listing without
          // its own item creates it, once.
          work.items.pop();
          work.items[0]!.body = `See ${marker(captureId)}`;
          const created = yield* service.capture(input());
          assert.strictEqual(created.outcome, "created");
          assert.strictEqual(created.captureId, captureId);
          assert.strictEqual(work.calls.create, 2);
          assert.isTrue(work.items[1]!.body.startsWith(marker(captureId)));
        }),
      ),
  );
});

describe("GitHub and Jira captures", () => {
  it.effect("a failed create stays uncertain and a missing match never creates again", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([issues]);
        yield* revise(agreed);
        const { service } = yield* instance(fakeBackend(work));
        // The issue is stored, but the reply is lost.
        work.state.afterCreate = Effect.fail(work.unavailable("create"));
        const error = yield* Effect.flip(service.capture(input()));
        assert.strictEqual(error._tag, "WorkCaptureUncertain");
        if (error._tag === "WorkCaptureUncertain") {
          assert.strictEqual(error.uncertainty, "unconfirmed");
          assert.isTrue(error.tracker);
          assert.include(error.message, "recoverItem");
        }
        const stored = yield* captureOf();
        assert.strictEqual(stored?.state, "uncertain");
        assert.strictEqual(work.items.length, 1);
        work.state.afterCreate = undefined;

        // The search has not indexed it yet; even a lookup that calls itself complete is no proof.
        const [issue] = work.items;
        work.state.unindexed.add(issue!.ref.itemId);
        for (const caller of [assistant, callerFor("fd-assistant-second")]) {
          const missing = yield* Effect.flip(service.capture(input({ caller })));
          assert.strictEqual(missing._tag, "WorkCaptureUncertain");
          if (missing._tag === "WorkCaptureUncertain") {
            assert.strictEqual(missing.uncertainty, "not_found");
          }
        }
        // A rebuilt instance does not create it again either.
        const next = yield* instance(fakeBackend(work));
        assert.strictEqual(
          (yield* Effect.flip(next.service.capture(input())))._tag,
          "WorkCaptureUncertain",
        );
        assert.strictEqual(work.calls.create, 1);

        // recoverItem takes only an item whose description opens with the marker.
        const other = work.add(issues.sourceId, "Something else", "Unrelated.");
        const mismatch = yield* Effect.flip(
          next.service.capture(input({ recoverItem: other.ref.itemId })),
        );
        assert.strictEqual(mismatch._tag, "WorkCaptureRefused");
        assert.strictEqual(
          mismatch._tag === "WorkCaptureRefused" ? mismatch.reason : undefined,
          "recover_mismatch",
        );
        const quoted = work.add(issues.sourceId, "Quote", `As said: ${marker(stored!.captureId)}`);
        assert.strictEqual(
          (yield* Effect.flip(next.service.capture(input({ recoverItem: quoted.ref.itemId }))))
            ._tag,
          "WorkCaptureRefused",
        );
        const recovered = yield* next.service.capture(input({ recoverItem: issue!.ref.itemId }));
        assert.strictEqual(recovered.outcome, "recovered");
        assert.strictEqual(recovered.item.itemId, issue!.ref.itemId);
        assert.strictEqual(work.calls.create, 1);
        assert.strictEqual((yield* captureOf())?.state, "captured");
        // Once recorded, recoverItem has nothing left to do.
        const unneeded = yield* Effect.flip(
          next.service.capture(input({ recoverItem: issue!.ref.itemId })),
        );
        assert.strictEqual(
          unneeded._tag === "WorkCaptureRefused" ? unneeded.reason : undefined,
          "recover_unneeded",
        );
      }),
    ),
  );

  it.effect("a match the search finds is adopted", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tickets]);
        yield* revise(agreed);
        const { service } = yield* instance(fakeBackend(work));
        work.state.afterCreate = Effect.fail(work.unavailable("create"));
        yield* Effect.flip(service.capture(input()));
        work.state.afterCreate = undefined;
        const result = yield* service.capture(input());
        assert.strictEqual(result.outcome, "recovered");
        assert.strictEqual(work.calls.create, 1);
      }),
    ),
  );
});

describe("abandoning a capture", () => {
  const abandonOf = (service: WorkCapture.WorkCapture["Service"]) =>
    service.abandon({ caller: assistant, projectId: alpha, ideaId: "export" });
  const reasonOf = (error: WorkCapture.WorkCaptureError) =>
    error._tag === "WorkCaptureRefused" ? error.reason : error._tag;

  it.effect("is refused while a writer runs or an unended Factory assignment uses it", () =>
    withDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* PortfolioStore.PortfolioStore;
        const work = makeWork([tasks]);
        yield* revise(agreed);
        const { service } = yield* instance(fakeBackend(work));
        assert.strictEqual(reasonOf(yield* Effect.flip(abandonOf(service))), "no_capture");

        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        work.state.afterCreate = Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        );
        const writing = yield* service.capture(input()).pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        assert.strictEqual(reasonOf(yield* Effect.flip(abandonOf(service))), "in_flight");
        yield* Deferred.succeed(release, undefined);
        const created = yield* Fiber.join(writing);
        work.state.afterCreate = undefined;

        yield* store.createAssignment({
          assignmentId: "assignment-1",
          projectId: alpha,
          ideaId: "export",
          executor: "foredeck",
        });
        yield* sql`INSERT INTO fd_assistant_factory_links (
            assignment_id, capture_id, source_id, item_id, kind, scope_hash, item_fingerprint,
            runtime_mode, delivery_id, control, created_at, updated_at
          ) VALUES (
            'assignment-1', ${created.captureId}, ${tasks.sourceId}, ${created.item.itemId},
            'single', 'scope', 'fingerprint', 'full-access', NULL, 'none', 'now', 'now'
          )`;
        assert.strictEqual(reasonOf(yield* Effect.flip(abandonOf(service))), "in_use");
        assert.strictEqual((yield* captureOf())?.captureId, created.captureId);

        // Once the assignment has ended, the capture can go.
        yield* store.transitionAssignment({
          assignmentId: "assignment-1",
          event: { type: "cancel" },
        });
        const abandoned = yield* abandonOf(service);
        assert.strictEqual(abandoned.captureId, created.captureId);
        assert.deepStrictEqual(abandoned.item, created.item);
        assert.isNull(yield* captureOf());
        // Its history stays, and so does its item.
        assert.deepStrictEqual(yield* eventsOf(created.captureId), [
          "claimed",
          "created",
          "abandoned",
        ]);
        assert.strictEqual(work.items.length, 1);

        // The next capture mints a new id and creates a new item.
        const fresh = yield* service.capture(input());
        assert.strictEqual(fresh.outcome, "created");
        assert.notStrictEqual(fresh.captureId, created.captureId);
        assert.notStrictEqual(fresh.item.itemId, created.item.itemId);
        assert.isTrue(work.items[1]!.body.startsWith(marker(fresh.captureId)));
        assert.strictEqual(work.calls.create, 2);
      }),
    ),
  );

  it.effect("drops an uncertain tracker capture so the next one creates anew", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([issues]);
        yield* revise(agreed);
        const { service } = yield* instance(fakeBackend(work));
        work.state.beforeCreate = Effect.fail(work.unavailable("create"));
        yield* Effect.flip(service.capture(input()));
        const uncertain = yield* captureOf();
        work.state.beforeCreate = undefined;
        const abandoned = yield* abandonOf(service);
        assert.strictEqual(abandoned.captureId, uncertain?.captureId);
        assert.isNull(abandoned.item);
        const fresh = yield* service.capture(input());
        assert.strictEqual(fresh.outcome, "created");
        assert.notStrictEqual(fresh.captureId, uncertain?.captureId);
        assert.deepStrictEqual(yield* eventsOf(uncertain!.captureId), [
          "claimed",
          "create_uncertain",
          "abandoned",
        ]);
      }),
    ),
  );
});

describe("updating a captured item", () => {
  /** A captured idea whose brief the owner authorized again after reviewing the item. */
  const captured = (
    work: ReturnType<typeof makeWork>,
    service: WorkCapture.WorkCapture["Service"],
  ) =>
    Effect.gen(function* () {
      yield* revise(agreed);
      const created = yield* service.capture(input());
      yield* revise({ executionAuthorized: true });
      return created;
    });
  const reasonOf = (error: WorkCapture.WorkCaptureError) =>
    error._tag === "WorkCaptureRefused" ? error.reason : error._tag;

  it.effect("rewrites an unchanged item at its revision and records its new fingerprint", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        const created = yield* captured(work, service);
        const before = yield* captureOf();
        yield* revise({ acceptanceCriteria: ["Exports CSV", "Has a test", "Works offline"] });
        yield* revise({ executionAuthorized: true });

        const updated = yield* service.capture(input());
        assert.strictEqual(updated.outcome, "updated");
        assert.strictEqual(updated.captureId, created.captureId);
        assert.deepStrictEqual(work.calls.update, [{ expectedRevision: "1" }]);
        const [item] = work.items;
        assert.include(item!.body, "3. Works offline");
        assert.isTrue(item!.body.startsWith(marker(created.captureId)));
        const after = yield* captureOf();
        assert.notStrictEqual(after?.itemFingerprint, before?.itemFingerprint);
        assert.strictEqual(after?.itemFingerprint, JSON.stringify([item!.title, item!.body]));
        assert.isFalse(updated.executionAuthorized);
        assert.isFalse((yield* briefOf()).executionAuthorized);
        assert.deepStrictEqual(yield* eventsOf(created.captureId), [
          "claimed",
          "created",
          "updated",
        ]);
        assert.strictEqual(work.calls.create, 1);
      }),
    ),
  );

  it.effect("only records a change that leaves the item's content as it is", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        const created = yield* captured(work, service);
        yield* revise({ priority: { rank: 1, reason: "Customers ask for it" } });
        const same = yield* service.capture(input());
        assert.strictEqual(same.outcome, "unchanged");
        assert.isTrue(same.executionAuthorized);
        // Delivering it as a parent instead is recorded, and needs authorizing again.
        const parent = yield* service.captureAsOwner(asOwner({ kind: "parent" }));
        assert.strictEqual(parent.outcome, "updated");
        assert.strictEqual(parent.kind, "parent");
        assert.isFalse(parent.executionAuthorized);
        assert.deepStrictEqual(work.calls.update, []);
        assert.strictEqual(work.items[0]!.revision, 1);
        // A parent captured earlier keeps its kind; the assistant cannot capture it as one again.
        const again = yield* Effect.flip(service.capture(input({ kind: "parent" })));
        assert.strictEqual(
          again._tag === "WorkCaptureRefused" ? again.reason : again._tag,
          "parent_retired",
        );
        assert.strictEqual((yield* captureOf())?.kind, "parent");
        assert.deepStrictEqual(yield* eventsOf(created.captureId), [
          "claimed",
          "created",
          "updated",
        ]);
      }),
    ),
  );

  it.effect("refuses an item edited elsewhere unless told to overwrite it", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* captured(work, service);
        const [item] = work.items;
        item!.body = `${item!.body}

The owner's own note.`;
        item!.revision += 1;
        yield* revise({ constraints: ["No new dependencies", "Keep it small"] });

        assert.strictEqual(reasonOf(yield* Effect.flip(service.capture(input()))), "external_edit");
        assert.deepStrictEqual(work.calls.update, []);
        assert.include(item!.body, "The owner's own note.");

        const overwritten = yield* service.capture(input({ overwrite: true }));
        assert.strictEqual(overwritten.outcome, "updated");
        assert.deepStrictEqual(work.calls.update, [{ expectedRevision: "2" }]);
        assert.notInclude(item!.body, "The owner's own note.");
        assert.include(item!.body, "- Keep it small");
      }),
    ),
  );

  it.effect("refuses a done or cancelled item", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* captured(work, service);
        yield* revise({ decisions: ["Use the menu"] });
        for (const status of ["done", "cancelled"] as const) {
          work.items[0]!.status = status;
          assert.strictEqual(reasonOf(yield* Effect.flip(service.capture(input()))), "item_closed");
          assert.strictEqual(
            reasonOf(yield* Effect.flip(service.capture(input({ overwrite: true })))),
            "item_closed",
          );
        }
        assert.deepStrictEqual(work.calls.update, []);
      }),
    ),
  );

  it.effect("re-reads after a failed update: unchanged fails, anything else is uncertain", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        const created = yield* captured(work, service);
        const recorded = (yield* captureOf())?.itemFingerprint;
        yield* revise({ decisions: ["Use the menu"] });
        yield* revise({ executionAuthorized: true });

        work.state.beforeUpdate = Effect.fail(work.unavailable("update"));
        const refusedUpdate = yield* Effect.flip(service.capture(input()));
        assert.strictEqual(refusedUpdate._tag, "WorkCaptureFailed");
        assert.strictEqual((yield* captureOf())?.itemFingerprint, recorded);
        assert.isTrue((yield* briefOf()).executionAuthorized);

        // Stored, but the reply is lost: the item no longer matches what was verified.
        work.state.beforeUpdate = undefined;
        work.state.afterUpdate = Effect.fail(work.unavailable("update"));
        const lost = yield* Effect.flip(service.capture(input()));
        assert.strictEqual(lost._tag, "WorkCaptureUncertain");
        assert.isNull((yield* captureOf())?.itemFingerprint);
        assert.isFalse((yield* briefOf()).executionAuthorized);
        assert.deepStrictEqual(yield* eventsOf(created.captureId), [
          "claimed",
          "created",
          "update_uncertain",
        ]);
        work.state.afterUpdate = undefined;
        // The update did land: the item says exactly what the brief says, which confirms it.
        const confirmed = yield* service.capture(input());
        assert.strictEqual(confirmed.outcome, "verified");
        assert.isTrue(confirmed.verified);
        assert.strictEqual(
          (yield* captureOf())?.itemFingerprint,
          JSON.stringify([work.items[0]!.title, work.items[0]!.body]),
        );
        assert.deepStrictEqual(work.calls.update, [
          { expectedRevision: "1" },
          { expectedRevision: "1" },
        ]);
      }),
    ),
  );

  it.effect("verifies an item whose read-back failed once a read shows what was written", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise(agreed);
        work.state.readFails = true;
        const created = yield* service.capture(input());
        assert.strictEqual(created.outcome, "created");
        assert.isFalse(created.verified);
        assert.isNull((yield* captureOf())?.itemFingerprint);
        work.state.readFails = false;
        yield* revise({ executionAuthorized: true });

        const verified = yield* service.capture(input());
        assert.strictEqual(verified.outcome, "verified");
        assert.isTrue(verified.verified);
        // Verifying sets the baseline execution is checked against, so it is authorized again.
        assert.isFalse(verified.executionAuthorized);
        assert.deepStrictEqual(work.calls.update, []);
        assert.strictEqual(work.calls.create, 1);
      }),
    ),
  );

  it.effect(
    "never confirms an unconfirmed item that someone edited, unless told to overwrite",
    () =>
      withDatabase(
        Effect.gen(function* () {
          const work = makeWork([tasks]);
          const { service } = yield* instance(fakeBackend(work));
          yield* revise(agreed);
          work.state.readFails = true;
          const created = yield* service.capture(input());
          assert.isFalse(created.verified);
          work.state.readFails = false;

          // Edited before any read confirmed what the item says, with the brief unchanged.
          const [item] = work.items;
          item!.title = "Export everything";
          item!.body = `${item!.body}\n\nAlso export PDF.`;
          item!.revision += 1;
          const refusedEdit = yield* Effect.flip(service.capture(input()));
          assert.strictEqual(reasonOf(refusedEdit), "item_unconfirmed");
          assert.isNull((yield* captureOf())?.itemFingerprint);
          assert.deepStrictEqual(work.calls.update, []);
          assert.strictEqual(item!.title, "Export everything");
          // Nor does a revised brief rewrite it on its own.
          yield* revise({ decisions: ["Use the menu"] });
          assert.strictEqual(
            reasonOf(yield* Effect.flip(service.capture(input()))),
            "item_unconfirmed",
          );
          assert.deepStrictEqual(work.calls.update, []);

          const overwritten = yield* service.capture(input({ overwrite: true }));
          assert.strictEqual(overwritten.outcome, "updated");
          assert.isTrue(overwritten.verified);
          assert.deepStrictEqual(work.calls.update, [{ expectedRevision: "2" }]);
          assert.strictEqual(item!.title, "Add the export button");
          assert.notInclude(item!.body, "Also export PDF.");
        }),
      ),
  );

  it.effect("refuses an edited item whose update outcome was lost", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* captured(work, service);
        yield* revise({ decisions: ["Use the menu"] });
        work.state.afterUpdate = Effect.fail(work.unavailable("update"));
        assert.strictEqual(
          (yield* Effect.flip(service.capture(input())))._tag,
          "WorkCaptureUncertain",
        );
        work.state.afterUpdate = undefined;
        work.items[0]!.body = `${work.items[0]!.body}\n\nThe owner's addition.`;
        work.items[0]!.revision += 1;
        assert.strictEqual(
          reasonOf(yield* Effect.flip(service.capture(input()))),
          "item_unconfirmed",
        );
        assert.isNull((yield* captureOf())?.itemFingerprint);
        assert.include(work.items[0]!.body, "The owner's addition.");
      }),
    ),
  );

  /** An owner's edit of the newest item, landing before the capture reads its write back. */
  const ownerAddition = (work: ReturnType<typeof makeWork>) =>
    Effect.sync(() => {
      const item = work.items.at(-1)!;
      item.body = `${item.body}\n\nThe owner's addition.`;
      item.revision += 1;
    });

  it.effect("an edit landing between the create and its read-back is never taken as written", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise(agreed);
        work.state.afterCreate = ownerAddition(work);
        const created = yield* service.capture(input());
        work.state.afterCreate = undefined;
        assert.strictEqual(created.outcome, "created");
        assert.isFalse(created.verified);
        const stored = yield* captureOf();
        assert.isNull(stored?.itemFingerprint);
        assert.notStrictEqual(
          stored?.contentHash,
          JSON.stringify([work.items[0]!.title, work.items[0]!.body]),
        );

        // A revised brief does not replace the owner's addition uninvited.
        yield* revise({ decisions: ["Use the menu"] });
        assert.strictEqual(
          reasonOf(yield* Effect.flip(service.capture(input()))),
          "item_unconfirmed",
        );
        assert.deepStrictEqual(work.calls.update, []);
        assert.include(work.items[0]!.body, "The owner's addition.");
        const overwritten = yield* service.capture(input({ overwrite: true }));
        assert.strictEqual(overwritten.outcome, "updated");
        assert.isTrue(overwritten.verified);
        assert.notInclude(work.items[0]!.body, "The owner's addition.");
      }),
    ),
  );

  it.effect("an edit landing between an update and its read-back is never taken as written", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* captured(work, service);
        yield* revise({ decisions: ["Use the menu"] });
        work.state.afterUpdate = ownerAddition(work);
        const updated = yield* service.capture(input());
        work.state.afterUpdate = undefined;
        assert.strictEqual(updated.outcome, "updated");
        assert.isFalse(updated.verified);
        assert.isNull((yield* captureOf())?.itemFingerprint);
        assert.isFalse((yield* briefOf()).executionAuthorized);

        yield* revise({ constraints: ["No new dependencies", "Keep it small"] });
        assert.strictEqual(
          reasonOf(yield* Effect.flip(service.capture(input()))),
          "item_unconfirmed",
        );
        assert.deepStrictEqual(work.calls.update, [{ expectedRevision: "1" }]);
        assert.include(work.items[0]!.body, "The owner's addition.");
        assert.include(work.items[0]!.body, "- Use the menu");
      }),
    ),
  );

  it.effect("stores a fingerprint only as the content recorded with it", () =>
    withDatabase(
      Effect.gen(function* () {
        const store = yield* WorkCaptureStore.WorkCaptureStore;
        const exit = yield* Effect.exit(
          store.write({
            expected: null,
            next: {
              projectId: alpha,
              ideaId: "export",
              captureId: "cap-invariant",
              sourceId: tasks.sourceId,
              kind: "single",
              state: "captured",
              writerInstanceId: "instance",
              itemId: WorkItemId.make("T-1"),
              itemKey: "T-1",
              itemUrl: null,
              itemFingerprint: "what an edit says",
              contentHash: "what was written",
              scopeHash: "scope",
              briefRevision: 1,
              itemKept: false,
            },
            event: "created",
          }),
        );
        assert.isTrue(Exit.isFailure(exit));
        assert.isNull(yield* captureOf());
      }),
    ),
  );

  it.effect("refuses an item that no longer exists", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* captured(work, service);
        work.items.pop();
        assert.strictEqual(reasonOf(yield* Effect.flip(service.capture(input()))), "item_missing");
        assert.strictEqual(work.calls.create, 1);
      }),
    ),
  );
});

describe("keeping an item edited in Work", () => {
  const reasonOf = (error: WorkCapture.WorkCaptureError) =>
    error._tag === "WorkCaptureRefused" ? error.reason : error._tag;
  const holdsOf = () =>
    Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql<{ readonly run_id: string }>`
        SELECT run_id FROM fd_assistant_authorization_holds
        WHERE project_id = ${alpha} AND idea_id = 'export'
      `,
    ).pipe(Effect.map((rows) => rows.map((row) => row.run_id)));
  const inRun = (run: string, overrides: Partial<WorkCapture.CaptureInput> = {}) =>
    input({ caller: callerFor("fd-assistant-owner", { run }), ...overrides });
  /** Captured and authorized, then the owner adds a criterion to the item in Work. */
  const editedByOwner = (
    work: ReturnType<typeof makeWork>,
    service: WorkCapture.WorkCapture["Service"],
  ) =>
    Effect.gen(function* () {
      yield* revise(agreed);
      yield* service.capture(input());
      yield* revise({ executionAuthorized: true });
      const item = work.items[0]!;
      item.body = item.body.replace("2. Has a test", "2. Has a test\n3. Shows a toast");
      item.revision += 1;
      return item;
    });

  it.effect("writes nothing, records what the item says and withdraws authorization unheld", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        const item = yield* editedByOwner(work, service);
        const edited = { title: item.title, body: item.body };

        const kept = yield* service.capture(inRun("run-1", { keepItem: true }));
        assert.strictEqual(kept.outcome, "kept");
        assert.isTrue(kept.verified);
        assert.isFalse(kept.executionAuthorized);
        assert.deepStrictEqual(work.calls.update, []);
        assert.deepStrictEqual({ title: item.title, body: item.body }, edited);

        const stored = yield* captureOf();
        assert.strictEqual(
          stored?.itemFingerprint,
          work.backend.fingerprint({ kind: "markdown", ...edited }),
        );
        assert.strictEqual(stored?.scopeHash, briefScopeHash(yield* briefOf()));
        assert.isTrue(stored?.itemKept);
        // The go-ahead given before the edit was for other text; nothing holds the run from a new one.
        assert.isFalse((yield* briefOf()).executionAuthorized);
        assert.deepStrictEqual(yield* holdsOf(), []);
      }),
    ),
  );

  it.effect("stands until the owner chooses overwrite", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        const item = yield* editedByOwner(work, service);
        const edited = { title: item.title, body: item.body };
        yield* service.capture(input({ keepItem: true }));
        yield* revise({ executionAuthorized: true });

        const unchanged = yield* service.capture(input());
        assert.strictEqual(unchanged.outcome, "unchanged");
        assert.isTrue(unchanged.executionAuthorized);

        yield* revise({ constraints: ["No new dependencies", "Keep it small"] });
        assert.strictEqual(reasonOf(yield* Effect.flip(service.capture(input()))), "external_edit");
        assert.deepStrictEqual(work.calls.update, []);
        assert.deepStrictEqual({ title: item.title, body: item.body }, edited);

        const overwritten = yield* service.capture(input({ overwrite: true }));
        assert.strictEqual(overwritten.outcome, "updated");
        assert.include(item.body, "- Keep it small");
        assert.notInclude(item.body, "Shows a toast");
        assert.isFalse((yield* captureOf())?.itemKept);
        assert.strictEqual((yield* service.capture(input())).outcome, "unchanged");
      }),
    ),
  );

  it.effect("is refused together with overwrite, and is no different for an unedited item", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* revise(agreed);
        yield* service.capture(input());
        yield* revise({ decisions: ["Use the menu"] });

        assert.strictEqual(
          reasonOf(yield* Effect.flip(service.capture(input({ keepItem: true, overwrite: true })))),
          "keep_and_overwrite",
        );
        assert.deepStrictEqual(work.calls.update, []);

        const updated = yield* service.capture(input({ keepItem: true }));
        assert.strictEqual(updated.outcome, "updated");
        assert.include(work.items[0]!.body, "- Use the menu");
        assert.isFalse((yield* captureOf())?.itemKept);
      }),
    ),
  );

  it.effect("refuses a closed item as before", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        const item = yield* editedByOwner(work, service);
        item.status = "done";
        assert.strictEqual(
          reasonOf(yield* Effect.flip(service.capture(input({ keepItem: true })))),
          "item_closed",
        );
        assert.isFalse((yield* captureOf())?.itemKept);
      }),
    ),
  );

  it.effect("leaves the hold on a capture that overwrites the edit", () =>
    withDatabase(
      Effect.gen(function* () {
        const work = makeWork([tasks]);
        const { service } = yield* instance(fakeBackend(work));
        yield* editedByOwner(work, service);
        const overwritten = yield* service.capture(inRun("run-1", { overwrite: true }));
        assert.strictEqual(overwritten.outcome, "updated");
        assert.deepStrictEqual(yield* holdsOf(), ["run-1"]);
      }),
    ),
  );
});
