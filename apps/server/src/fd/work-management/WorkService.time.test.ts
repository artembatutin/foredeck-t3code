import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";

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

const alpha = ProjectId.make("project-alpha");
const startedAt = "2026-12-10T14:00:00.000Z";

const withJira = (adapters: ReadonlyArray<WorkSourceAdapter>) => {
  const harness = makeHarness(adapters);
  harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
  return harness;
};

const jiraItem = Effect.gen(function* () {
  const work = yield* WorkService.WorkService;
  const source = yield* work.saveSource(owner, {
    projectId: alpha,
    label: "PROJ",
    config: jiraConfig("PROJ"),
    apiToken: "token",
  });
  const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Fix login" });
  return { work, ref: item.ref };
});

describe("WorkService time", () => {
  it.effect("logs time once for a retried request and undoes it by deleting that log", () => {
    const jira = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    return Effect.gen(function* () {
      const { work, ref } = yield* jiraItem;
      const input = {
        ref,
        duration: "1h 30m",
        startedAt,
        note: "Pairing",
        clientRequestId: "log-req-1",
      };
      const logged = yield* work.logTime(owner, input);
      assert.deepStrictEqual(yield* work.logTime(owner, input), logged);
      assert.strictEqual(jira.count("logTime"), 1);
      assert.deepStrictEqual(jira.timeLogs, [
        { logId: logged.logId, itemId: ref.itemId, duration: "1h 30m", startedAt, note: "Pairing" },
      ]);

      yield* work.deleteTimeLog(owner, { ref, logId: logged.logId });
      assert.deepStrictEqual(jira.timeLogs, []);
      // A deliberate delete restores nothing; the source gives the time back.
      assert.strictEqual(jira.restoredRemaining.size, 0);
    }).pipe(Effect.provide(withJira([jira.adapter]).layer));
  });

  it.effect("passes an undo's remaining estimate from before the log to the source", () => {
    const jira = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    return Effect.gen(function* () {
      const { work, ref } = yield* jiraItem;
      const first = yield* work.logTime(owner, { ref, duration: "15m", startedAt });
      yield* work.deleteTimeLog(owner, { ref, logId: first.logId, restoreRemaining: null });
      assert.deepStrictEqual([...jira.restoredRemaining], [[ref.itemId, null]]);

      const second = yield* work.logTime(owner, { ref, duration: "15m", startedAt });
      yield* work.deleteTimeLog(owner, { ref, logId: second.logId, restoreRemaining: "4h" });
      assert.deepStrictEqual([...jira.restoredRemaining], [[ref.itemId, "4h"]]);
    }).pipe(Effect.provide(withJira([jira.adapter]).layer));
  });

  it.effect("updates the log named, refusing a bad duration or a reader before any call", () => {
    const jira = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    return Effect.gen(function* () {
      const { work, ref } = yield* jiraItem;
      const logged = yield* work.logTime(owner, { ref, duration: "30m", startedAt, note: "Old" });
      const other = yield* work.logTime(owner, { ref, duration: "1h", startedAt });
      const later = "2026-12-11T09:00:00.000Z";
      const totals = yield* work.updateTimeLog(owner, {
        ref,
        logId: logged.logId,
        duration: "45m",
        startedAt: later,
        note: "New",
      });
      assert.strictEqual(jira.count("updateTimeLog"), 1);
      assert.property(totals, "timeSpentSeconds");
      assert.deepStrictEqual(jira.timeLogs, [
        { logId: logged.logId, itemId: ref.itemId, duration: "45m", startedAt: later, note: "New" },
        { logId: other.logId, itemId: ref.itemId, duration: "1h", startedAt, note: "" },
      ]);

      const refused = yield* Effect.flip(
        work.updateTimeLog(owner, {
          ref,
          logId: logged.logId,
          duration: "45 minutes",
          startedAt,
          note: "",
        }),
      );
      assert.strictEqual(refused._tag, "WorkInvalid");
      const denied = yield* Effect.flip(
        work.updateTimeLog(reader, {
          ref,
          logId: logged.logId,
          duration: "1h",
          startedAt,
          note: "",
        }),
      );
      assert.strictEqual(denied._tag, "WorkPermissionDenied");
      assert.strictEqual(jira.count("updateTimeLog"), 1);
    }).pipe(Effect.provide(withJira([jira.adapter]).layer));
  });

  it.effect("refuses a duration in another form before any call to the source", () => {
    const jira = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    return Effect.gen(function* () {
      const { work, ref } = yield* jiraItem;
      const before = jira.calls.length;
      const refused = yield* Effect.flip(
        work.logTime(owner, { ref, duration: "90 minutes", startedAt }),
      );
      assert.strictEqual(refused._tag, "WorkInvalid");
      assert.strictEqual(
        refused._tag === "WorkInvalid" ? refused.detail : "",
        'The duration "90 minutes" is not a Jira duration such as 4h, 1d 4h or 30m: weeks, days, hours and minutes, largest first.',
      );
      const estimate = yield* Effect.flip(work.setEstimate(owner, { ref, estimate: "1.5h" }));
      assert.strictEqual(estimate._tag, "WorkInvalid");
      const remaining = yield* Effect.flip(
        work.setEstimate(owner, { ref, estimate: "1d", remaining: "2 hours" }),
      );
      assert.strictEqual(remaining._tag, "WorkInvalid");
      assert.strictEqual(jira.calls.length, before);
    }).pipe(Effect.provide(withJira([jira.adapter]).layer));
  });

  it.effect("sets and clears the original estimate", () => {
    const jira = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    return Effect.gen(function* () {
      const { work, ref } = yield* jiraItem;
      yield* work.setEstimate(owner, { ref, estimate: "1d 4h" });
      assert.strictEqual(jira.estimates.get(ref.itemId), "1d 4h");
      yield* work.setEstimate(owner, { ref, estimate: null });
      assert.strictEqual(jira.estimates.get(ref.itemId), null);
    }).pipe(Effect.provide(withJira([jira.adapter]).layer));
  });

  it.effect("sends a remaining estimate to the source and returns its totals", () => {
    const jira = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    return Effect.gen(function* () {
      const { work, ref } = yield* jiraItem;
      yield* work.setEstimate(owner, { ref, estimate: "1d" });
      assert.isFalse(jira.remainingEstimates.has(ref.itemId));
      const totals = yield* work.setEstimate(owner, { ref, estimate: "1d", remaining: "2h" });
      assert.strictEqual(jira.remainingEstimates.get(ref.itemId), "2h");
      assert.strictEqual(totals.remaining, "2h");
      assert.strictEqual(totals.originalEstimate, "1d");
      yield* work.setEstimate(owner, { ref, estimate: "1d", remaining: null });
      assert.strictEqual(jira.remainingEstimates.get(ref.itemId), null);
    }).pipe(Effect.provide(withJira([jira.adapter]).layer));
  });

  it.effect("takes a zero remaining estimate, as an undo on a fully logged item sends", () => {
    const jira = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    return Effect.gen(function* () {
      const { work, ref } = yield* jiraItem;
      yield* work.setEstimate(owner, { ref, estimate: "2d", remaining: "1d" });
      const totals = yield* work.setEstimate(owner, { ref, estimate: "1d", remaining: "0m" });
      assert.strictEqual(jira.estimates.get(ref.itemId), "1d");
      assert.strictEqual(jira.remainingEstimates.get(ref.itemId), "0m");
      assert.strictEqual(totals.remaining, "0m");
      const refused = yield* Effect.flip(
        work.setEstimate(owner, { ref, estimate: "1d", remaining: "0" }),
      );
      assert.strictEqual(refused._tag, "WorkInvalid");
    }).pipe(Effect.provide(withJira([jira.adapter]).layer));
  });

  it.effect("needs the Work write grant", () => {
    const jira = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    return Effect.gen(function* () {
      const { work, ref } = yield* jiraItem;
      const denied = yield* Effect.flip(work.logTime(reader, { ref, duration: "1h", startedAt }));
      assert.strictEqual(denied._tag, "WorkPermissionDenied");
      assert.strictEqual(jira.count("logTime"), 0);
    }).pipe(Effect.provide(withJira([jira.adapter]).layer));
  });

  it.effect("refuses time on a source that keeps none", () => {
    const markdown = fakeAdapter("markdown");
    const {
      logTime: _log,
      deleteTimeLog: _delete,
      updateTimeLog: _update,
      setEstimate: _set,
      ...timeless
    } = markdown.adapter;
    const harness = withJira([timeless]);
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const ref = { sourceId: source.sourceId, itemId: WorkItemId.make("item-1") };
      const refused = yield* Effect.flip(work.logTime(owner, { ref, duration: "1h", startedAt }));
      assert.strictEqual(refused._tag, "WorkUnsupported");
    }).pipe(Effect.provide(harness.layer));
  });
});
