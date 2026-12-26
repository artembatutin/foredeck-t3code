import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkItemRef,
  WorkJiraSourceConfig,
  WorkThreadMode,
  WorkTransition,
} from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";

import {
  at,
  fakeAdapter,
  jiraConfig,
  makeHarness,
  owner,
  projectRow,
  reader,
  threadShell,
} from "./testkit/fakes.ts";
import * as WorkService from "./WorkService.ts";

const alpha = ProjectId.make("project-alpha");
const thread = ThreadId.make("thread-delivery");

const transition = (
  id: string,
  toName: string,
  to: WorkTransition["to"] = "in_progress",
  requiresFields = false,
): WorkTransition => ({ id, name: `Move to ${toName}`, to, toName, requiresFields });

/** The team's board: every column reachable from every other. */
const BOARD: ReadonlyArray<WorkTransition> = [
  transition("11", "Backlog", "todo"),
  transition("21", "Committed", "todo"),
  transition("31", "In Progress"),
  transition("41", "Under Review"),
  transition("51", "Ready for QA"),
  transition("61", "Done", "done"),
];

const NAMED = {
  startStatus: "in progress",
  pullRequestStatus: "Under Review",
  mergeStatus: "Ready for QA",
} as const;

const openPullRequest = {
  host: "github.com",
  repository: "acme/alpha",
  number: 12,
  url: "https://github.com/acme/alpha/pull/12",
  source: "agent" as const,
  linkedAt: at,
  snapshot: null,
  stack: null,
};
const mergedPullRequest = {
  ...openPullRequest,
  snapshot: {
    state: "merged" as const,
    title: "Fix",
    headBranch: "fix",
    baseBranch: "main",
    isDraft: false,
    updatedAt: at,
    syncedAt: at,
    mergedAt: at,
    closedAt: at,
  },
};

/**
 * A Jira source with the moves given, and one story in Committed on the board above. `launch`
 * starts a delivery on it as Factory does, which links its thread as started.
 */
const story = (
  moves: Partial<Pick<WorkJiraSourceConfig, keyof typeof NAMED>> = NAMED,
  board: ReadonlyArray<WorkTransition> = BOARD,
) => {
  const jira = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
  const harness = makeHarness([jira.adapter]);
  harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
  const run = Effect.gen(function* () {
    const work = yield* WorkService.WorkService;
    const source = yield* work.saveSource(owner, {
      projectId: alpha,
      label: "Board",
      config: { ...(jiraConfig("PROJ") as WorkJiraSourceConfig), closeOnMerge: true, ...moves },
      apiToken: "token",
    });
    const { ref } = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Story" });
    jira.edit(ref.itemId, {
      nativeStatus: { id: "21", name: "Committed" },
      transitions: board,
    });
    yield* work.refresh(owner, { sourceId: source.sourceId });
    const launch = work.linkLaunch(
      { ref, threadId: thread, origin: "factory" },
      Effect.sync(() => harness.threads.set(thread, threadShell(thread, alpha))),
    );
    const statusName = () => jira.item(ref.itemId)?.nativeStatus?.name;
    const pullRequestOpens = Effect.gen(function* () {
      harness.threads.set(thread, threadShell(thread, alpha, { pullRequests: [openPullRequest] }));
      yield* work.pullRequestOpened(thread);
    });
    const held = work.getItem(reader, { ref }).pipe(Effect.map((item) => item.held));
    return { work, source, ref, launch, statusName, pullRequestOpens, held };
  });
  return { jira, harness, run };
};

/** Starts a thread of `mode` on the item as Work's own thread start does. */
const startThread = (
  work: WorkService.WorkService["Service"],
  jira: ReturnType<typeof fakeAdapter>,
  ref: WorkItemRef,
  mode: WorkThreadMode,
) =>
  Effect.gen(function* () {
    const source = yield* work.resolveSource(ref.sourceId);
    return yield* work.autoStartItem({
      actor: owner,
      source,
      ref,
      threadId: ThreadId.make(`thread-${mode}`),
      item: jira.item(ref.itemId)!,
      mode,
    });
  });

describe("Jira status moves", () => {
  describe("when work starts", () => {
    it.effect("moves an Implement thread's issue to the named status", () => {
      const { jira, harness, run } = story();
      return Effect.gen(function* () {
        const { work, ref, statusName } = yield* run;
        assert.isTrue(yield* startThread(work, jira, ref, "implement"));
        assert.strictEqual(statusName(), "In Progress");
        assert.strictEqual(jira.count("setStatus"), 1);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect.each(["plan", "scope", "breakdown"] as const)(
      "leaves the issue where it is for a %s thread",
      (mode) => {
        const { jira, harness, run } = story();
        return Effect.gen(function* () {
          const { work, ref, statusName } = yield* run;
          assert.isFalse(yield* startThread(work, jira, ref, mode));
          assert.strictEqual(statusName(), "Committed");
          assert.strictEqual(jira.count("setStatus"), 0);
        }).pipe(Effect.provide(harness.layer));
      },
    );

    it.effect("moves a delivery's issue once, and never back from the review status", () => {
      const { jira, harness, run } = story();
      return Effect.gen(function* () {
        const { work, ref, launch, statusName, pullRequestOpens } = yield* run;
        yield* launch;
        assert.strictEqual(statusName(), "In Progress");
        yield* pullRequestOpens;
        assert.strictEqual(statusName(), "Under Review");
        // A later thread of the same delivery starts while its pull request is under review.
        yield* work.linkLaunch(
          { ref, threadId: ThreadId.make("thread-review"), origin: "factory" },
          Effect.sync(() =>
            harness.threads.set(
              ThreadId.make("thread-review"),
              threadShell(ThreadId.make("thread-review"), alpha),
            ),
          ),
        );
        assert.strictEqual(statusName(), "Under Review");
        assert.strictEqual(jira.count("setStatus"), 2);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("moves nothing without a named start status", () => {
      const { jira, harness, run } = story({});
      return Effect.gen(function* () {
        const { work, ref, statusName } = yield* run;
        assert.isFalse(yield* startThread(work, jira, ref, "implement"));
        assert.strictEqual(statusName(), "Committed");
        assert.strictEqual(jira.count("setStatus"), 0);
      }).pipe(Effect.provide(harness.layer));
    });
  });

  describe("when a pull request opens", () => {
    it.effect("moves the issue once per item and pull request", () => {
      const { jira, harness, run } = story();
      return Effect.gen(function* () {
        const { launch, statusName, pullRequestOpens } = yield* run;
        yield* launch;
        yield* pullRequestOpens;
        assert.strictEqual(statusName(), "Under Review");
        const writes = jira.count("setStatus");
        const reads = jira.calls.length;
        yield* pullRequestOpens;
        assert.strictEqual(jira.count("setStatus"), writes);
        assert.deepStrictEqual(jira.calls.slice(reads), []);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("leaves an issue someone moved in Jira since the start", () => {
      const { jira, harness, run } = story();
      return Effect.gen(function* () {
        const { ref, launch, statusName, pullRequestOpens } = yield* run;
        yield* launch;
        jira.edit(ref.itemId, { nativeStatus: { id: "11", name: "Backlog" }, status: "todo" });
        yield* pullRequestOpens;
        assert.strictEqual(statusName(), "Backlog");
        assert.strictEqual(jira.count("setStatus"), 1);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("counts an issue already in the named status as moved", () => {
      const { jira, harness, run } = story();
      return Effect.gen(function* () {
        const { ref, work, launch, statusName, pullRequestOpens } = yield* run;
        yield* launch;
        yield* pullRequestOpens;
        // Moved on to review by hand and back; Work left it in Under Review, where it is.
        jira.edit(ref.itemId, { nativeStatus: { id: "41", name: "UNDER REVIEW" } });
        harness.threads.set(
          thread,
          threadShell(thread, alpha, { pullRequests: [{ ...openPullRequest, number: 13 }] }),
        );
        yield* work.pullRequestOpened(thread);
        assert.strictEqual(statusName(), "UNDER REVIEW");
        assert.strictEqual(jira.count("setStatus"), 2);
      }).pipe(Effect.provide(harness.layer));
    });

    const refusals = [
      {
        name: "two transitions lead to the status",
        board: [...BOARD, transition("42", "Under Review")],
      },
      { name: "no transition leads to it", board: BOARD.filter((entry) => entry.id !== "41") },
      {
        name: "its transition needs fields",
        board: BOARD.map((entry) =>
          entry.id === "41" ? transition("41", "Under Review", "in_progress", true) : entry,
        ),
      },
    ];

    it.effect.each(refusals)("moves nothing and fails nothing when $name", ({ board }) => {
      const { jira, harness, run } = story(NAMED, board);
      return Effect.gen(function* () {
        const { work, ref, launch, statusName, pullRequestOpens, held } = yield* run;
        yield* launch;
        assert.strictEqual(statusName(), "In Progress");
        // The run ended and its result waits on the owner, who reads why nothing moved.
        yield* work.holdThreadResult({ ref, threadId: thread, runStatus: "completed", at });
        yield* pullRequestOpens;
        assert.strictEqual(statusName(), "In Progress");
        assert.strictEqual(jira.count("setStatus"), 1);
        assert.isString((yield* held)?.statusMoveSkipped);
      }).pipe(Effect.provide(harness.layer));
    });
  });

  describe("when the pull request merges", () => {
    it.effect("moves a thread's issue to the named status instead of Done", () => {
      const { jira, harness, run } = story();
      return Effect.gen(function* () {
        const { work, ref, launch, statusName, pullRequestOpens, held } = yield* run;
        yield* launch;
        yield* pullRequestOpens;
        yield* work.holdThreadResult({
          ref,
          threadId: thread,
          runStatus: "completed",
          at,
          pullRequestNumber: 12,
          itemStatus: "in_progress",
        });
        harness.threads.set(
          thread,
          threadShell(thread, alpha, { pullRequests: [mergedPullRequest] }),
        );
        yield* work.closeMergedThread(thread);
        assert.strictEqual(statusName(), "Ready for QA");
        assert.strictEqual(jira.item(ref.itemId)?.status, "in_progress");
        assert.strictEqual(jira.count("setStatus"), 3);
        assert.isUndefined(yield* held);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("keeps the result, and asks once, when no transition leads to the status", () => {
      const { jira, harness, run } = story(
        NAMED,
        BOARD.filter((entry) => entry.toName !== "Ready for QA"),
      );
      return Effect.gen(function* () {
        const { work, ref, launch, statusName, pullRequestOpens, held } = yield* run;
        yield* launch;
        yield* pullRequestOpens;
        yield* work.holdThreadResult({ ref, threadId: thread, runStatus: "completed", at });
        harness.threads.set(
          thread,
          threadShell(thread, alpha, { pullRequests: [mergedPullRequest] }),
        );
        yield* work.closeMergedThread(thread);
        assert.strictEqual(statusName(), "Under Review");
        assert.strictEqual(jira.count("setStatus"), 2);
        assert.isString((yield* held)?.statusMoveSkipped);
        const reads = jira.calls.length;
        yield* work.closeMergedThread(thread);
        assert.deepStrictEqual(jira.calls.slice(reads), []);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("moves a delivery's issue there itself and tells Factory not to close it", () => {
      const { harness, run } = story();
      return Effect.gen(function* () {
        const { work, ref, launch, statusName, pullRequestOpens, held } = yield* run;
        yield* launch;
        yield* pullRequestOpens;
        const { close } = yield* work.deliveryEnded({
          ref,
          outcome: "done",
          itemStatus: "in_progress",
          pullRequest: { number: 12, threadId: thread },
        });
        assert.isFalse(close);
        assert.strictEqual(statusName(), "Ready for QA");
        assert.isUndefined(yield* held);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("closes as today without a named merge status", () => {
      const { jira, harness, run } = story({ pullRequestStatus: "Under Review" });
      return Effect.gen(function* () {
        const { work, ref, launch, statusName, pullRequestOpens } = yield* run;
        yield* launch;
        yield* pullRequestOpens;
        const { close } = yield* work.deliveryEnded({
          ref,
          outcome: "done",
          itemStatus: "in_progress",
          pullRequest: { number: 12, threadId: thread },
        });
        assert.isTrue(close);
        assert.strictEqual(statusName(), "Under Review");
        assert.strictEqual(jira.count("setStatus"), 1);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("leaves an issue someone moved in Jira after the review move", () => {
      const { jira, harness, run } = story();
      return Effect.gen(function* () {
        const { work, ref, launch, statusName, pullRequestOpens, held } = yield* run;
        yield* launch;
        yield* pullRequestOpens;
        jira.edit(ref.itemId, { nativeStatus: { id: "31", name: "In Progress" } });
        const { close } = yield* work.deliveryEnded({
          ref,
          outcome: "done",
          itemStatus: "in_progress",
          pullRequest: { number: 12, threadId: thread },
        });
        assert.isFalse(close);
        assert.strictEqual(statusName(), "In Progress");
        assert.isString((yield* held)?.statusMoveSkipped);
      }).pipe(Effect.provide(harness.layer));
    });
  });

  it.effect("keeps the stored names on a save without the keys, and clears one set to null", () => {
    const { harness, run } = story();
    return Effect.gen(function* () {
      const { work, source } = yield* run;
      const save = (config: WorkJiraSourceConfig) =>
        work.saveSource(owner, {
          sourceId: source.sourceId,
          projectId: alpha,
          label: source.label,
          config,
        });
      const older = yield* save({ ...(jiraConfig("PROJ") as WorkJiraSourceConfig) });
      assert.deepInclude(older.config, NAMED);
      assert.deepInclude(older.config, { closeOnMerge: true });
      const cleared = yield* save({
        ...(jiraConfig("PROJ") as WorkJiraSourceConfig),
        startStatus: null,
      });
      assert.deepInclude(cleared.config, {
        startStatus: null,
        pullRequestStatus: NAMED.pullRequestStatus,
      });
    }).pipe(Effect.provide(harness.layer));
  });
});
