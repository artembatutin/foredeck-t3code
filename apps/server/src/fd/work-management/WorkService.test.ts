/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import { assert, describe, it } from "@effect/vitest";
import {
  AuthSettingsWriteScope,
  AuthWorkReadScope,
  AuthWorkWriteScope,
} from "@t3tools/contracts/auth";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  workItemHeld,
  type WorkItemRef,
  workItemScopeChanged,
  workItemWaiting,
  workSourceClosesOnMerge,
  type WorkSourceConfig,
  workSourceItemTemplate,
  WorkSourceId,
  type WorkThreadLink,
} from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import type { WorkActor } from "./authority.ts";
import { WorkRateLimited, WorkUnauthenticated, type WorkDomainError } from "./errors.ts";
import { workItemScopeFingerprint } from "./model/scope.ts";
import * as WorkLinkStore from "./persistence/WorkLinkStore.ts";
import * as WorkSourceStore from "./persistence/WorkSourceStore.ts";
import type { WorkSourceAdapter } from "./sources/WorkSourceAdapter.ts";
import {
  agent,
  at,
  fakeAdapter,
  jiraConfig,
  makeHarness,
  markdownConfig,
  owner,
  projectRow,
  reader,
  threadShell,
} from "./testkit/fakes.ts";
import * as WorkService from "./WorkService.ts";
import * as WorkSyncReactor from "./sync/WorkSyncReactor.ts";

const alpha = ProjectId.make("project-alpha");
const beta = ProjectId.make("project-beta");

/** A harness with project alpha already known to the environment. */
const seeded = (...adapters: ReadonlyArray<WorkSourceAdapter>) => {
  const harness = makeHarness(adapters);
  harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
  return harness;
};

const failureOf = <A>(effect: Effect.Effect<A, WorkDomainError>) =>
  Effect.flip(effect).pipe(
    Effect.map((error) =>
      error._tag === "WorkPermissionDenied" ? `denied:${error.requiredPermission}` : error._tag,
    ),
  );

describe("WorkService sources", () => {
  it.effect("saves, updates, disconnects, restores and revives a source", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const config = markdownConfig(".foredeck/work");

      const saved = yield* work.saveSource(owner, { projectId: alpha, label: "Tasks", config });
      assert.strictEqual(saved.kind, "markdown");
      assert.strictEqual(saved.identity, ".foredeck/work");
      assert.strictEqual(saved.state, "active");
      assert.strictEqual(saved.version, 1);
      assert.deepStrictEqual(saved.credential, { configured: false });
      assert.deepStrictEqual(saved.health, { status: "ok" });
      assert.deepStrictEqual(saved.capabilities, markdown.adapter.capabilities);
      assert.deepStrictEqual(markdown.prepared, [".foredeck/work"]);
      assert.deepStrictEqual(markdown.tested, [{ identity: ".foredeck/work", secret: undefined }]);
      assert.deepStrictEqual(
        yield* work.listSources(owner, { projectId: alpha, includeDisconnected: false }),
        { sources: [saved] },
      );

      assert.strictEqual(
        yield* failureOf(work.saveSource(owner, { projectId: alpha, label: "Again", config })),
        "WorkConflict",
      );

      const renamed = yield* work.saveSource(owner, {
        sourceId: saved.sourceId,
        expectedVersion: 1,
        projectId: alpha,
        label: "Renamed",
        config,
      });
      assert.strictEqual(renamed.label, "Renamed");
      assert.strictEqual(renamed.version, 2);
      assert.isFalse(workSourceClosesOnMerge(renamed.config));
      // Closing on merge is saved on, and a client built before the setting, which sends no
      // such key, does not turn it off; only a save that says off does.
      const set = (closeOnMerge: boolean): WorkSourceConfig => ({
        kind: "markdown",
        directory: ".foredeck/work",
        autoStart: true,
        closeOnMerge,
      });
      const closes = Effect.fn(function* (expectedVersion: number, sent: WorkSourceConfig) {
        const stored = yield* work.saveSource(owner, {
          sourceId: saved.sourceId,
          expectedVersion,
          projectId: alpha,
          label: "Renamed",
          config: sent,
        });
        return workSourceClosesOnMerge(stored.config);
      });
      assert.deepStrictEqual(
        [
          yield* closes(2, set(true)),
          yield* closes(3, config),
          yield* closes(4, set(false)),
          yield* closes(5, config),
        ],
        [true, true, false, false],
      );
      assert.strictEqual(
        yield* failureOf(
          work.saveSource(owner, {
            sourceId: saved.sourceId,
            expectedVersion: 1,
            projectId: alpha,
            label: "Stale",
            config,
          }),
        ),
        "WorkSourceStale",
      );

      const disconnected = yield* work.disconnectSource(owner, { sourceId: saved.sourceId });
      assert.strictEqual(disconnected.state, "disconnected");
      assert.deepStrictEqual(
        yield* work.listSources(owner, { projectId: alpha, includeDisconnected: false }),
        { sources: [] },
      );
      assert.strictEqual(
        yield* failureOf(
          work.saveSource(owner, {
            sourceId: saved.sourceId,
            projectId: alpha,
            label: "Edit",
            config,
          }),
        ),
        "WorkInvalid",
      );
      const tombstones = yield* work.listSources(owner, {
        projectId: alpha,
        includeDisconnected: true,
      });
      assert.deepStrictEqual(
        tombstones.sources.map((source) => source.state),
        ["disconnected"],
      );
      assert.strictEqual(
        yield* failureOf(work.listItems(owner, { sourceId: saved.sourceId, limit: 50 })),
        "WorkUnavailable",
      );
      assert.strictEqual(
        yield* failureOf(
          work.listItems(owner, {
            sourceId: WorkSourceId.make("00000000-0000-4000-8000-000000000000"),
            limit: 50,
          }),
        ),
        "WorkSourceNotFound",
      );

      // A source cannot come back to a project that is gone.
      harness.projects.delete(alpha);
      assert.strictEqual(
        yield* failureOf(work.restoreSource(owner, { sourceId: saved.sourceId })),
        "WorkInvalid",
      );
      harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
      const restored = yield* work.restoreSource(owner, { sourceId: saved.sourceId });
      assert.strictEqual(restored.state, "active");

      yield* work.disconnectSource(owner, { sourceId: saved.sourceId });
      const revived = yield* work.saveSource(owner, { projectId: alpha, label: "Back", config });
      assert.strictEqual(revived.sourceId, saved.sourceId);
      assert.strictEqual(revived.state, "active");
      assert.strictEqual(revived.label, "Back");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("refuses each call without the grant it needs", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const none: WorkActor = { id: "session:none", grants: [], label: "owner" };
      const settingsOnly: WorkActor = {
        id: "session:settings",
        grants: [AuthSettingsWriteScope],
        label: "owner",
      };
      const sourceId = WorkSourceId.make("11111111-1111-4111-8111-111111111111");
      const ref = { sourceId, itemId: WorkItemId.make("item-1") };

      assert.strictEqual(
        yield* failureOf(work.listSources(none, { includeDisconnected: false })),
        `denied:${AuthWorkReadScope}`,
      );
      assert.strictEqual(
        yield* failureOf(work.listItems(settingsOnly, { sourceId, limit: 50 })),
        `denied:${AuthWorkReadScope}`,
      );
      assert.strictEqual(
        yield* failureOf(
          work.saveSource(reader, {
            projectId: alpha,
            label: "Tasks",
            config: markdownConfig("tasks"),
          }),
        ),
        `denied:${AuthSettingsWriteScope}`,
      );
      assert.strictEqual(
        yield* failureOf(work.disconnectSource(reader, { sourceId })),
        `denied:${AuthSettingsWriteScope}`,
      );
      assert.strictEqual(
        yield* failureOf(
          work.testSource(reader, { projectId: alpha, config: markdownConfig("tasks") }),
        ),
        `denied:${AuthSettingsWriteScope}`,
      );
      assert.strictEqual(
        yield* failureOf(work.createItem(reader, { sourceId, title: "Task" })),
        `denied:${AuthWorkWriteScope}`,
      );
      assert.strictEqual(
        yield* failureOf(work.setStatus(reader, { ref, status: "done" })),
        `denied:${AuthWorkWriteScope}`,
      );
      assert.strictEqual(
        yield* failureOf(work.dismissResult(reader, { ref })),
        `denied:${AuthWorkWriteScope}`,
      );
      assert.strictEqual(
        yield* failureOf(
          work.setLink(reader, { ref, threadId: ThreadId.make("thread-1"), action: "link" }),
        ),
        `denied:${AuthWorkWriteScope}`,
      );
      // Asking to look again is a read.
      assert.strictEqual(yield* failureOf(work.refresh(none, {})), `denied:${AuthWorkReadScope}`);
      yield* work.refresh(reader, {});
      assert.deepStrictEqual(yield* work.listLinks(reader, {}), { links: [], truncated: false });
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("rejects source kinds this server lacks, unknown projects and failed tests", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      assert.strictEqual(
        yield* failureOf(
          work.saveSource(owner, {
            projectId: alpha,
            label: "Issues",
            config: { kind: "github", host: "github.com", owner: "acme", name: "app" },
          }),
        ),
        "WorkUnsupported",
      );
      assert.strictEqual(
        yield* failureOf(
          work.saveSource(owner, {
            projectId: ProjectId.make("project-elsewhere"),
            label: "Tasks",
            config: markdownConfig("tasks"),
          }),
        ),
        "WorkInvalid",
      );
      assert.deepStrictEqual(
        yield* work.testSource(owner, { projectId: alpha, config: markdownConfig("nope") }),
        { ok: false, message: "That directory cannot hold tasks." },
      );
      assert.deepStrictEqual(
        yield* work.testSource(owner, { projectId: alpha, config: markdownConfig("tasks") }),
        { ok: true, identity: "tasks" },
      );
      markdown.fail = new WorkRateLimited({});
      assert.deepStrictEqual(
        yield* work.testSource(owner, { projectId: alpha, config: markdownConfig("tasks") }),
        { ok: false, message: "The source is rate limiting requests; try again later." },
      );
      markdown.fail = null;
      assert.strictEqual(
        yield* failureOf(
          work.testSource(owner, {
            projectId: alpha,
            sourceId: WorkSourceId.make("00000000-0000-4000-8000-000000000000"),
            config: markdownConfig("tasks"),
          }),
        ),
        "WorkSourceNotFound",
      );
      assert.strictEqual(
        yield* failureOf(
          work.saveSource(owner, {
            projectId: alpha,
            label: "Nope",
            config: markdownConfig("nope"),
          }),
        ),
        "WorkInvalid",
      );
      assert.deepStrictEqual(yield* work.listSources(owner, { includeDisconnected: true }), {
        sources: [],
      });
      assert.deepStrictEqual(markdown.prepared, []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "keeps a Jira source's label on a save without it and clears it on an empty one",
    () => {
      const jira = fakeAdapter("jira");
      const harness = seeded(jira.adapter);
      return Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const labelOf = (config: WorkSourceConfig) =>
          config.kind === "jira" ? config.label : "not jira";
        const saved = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Board",
          config: { ...jiraConfig("ONE"), label: "repo-a" } as WorkSourceConfig,
          apiToken: "token-1",
        });
        assert.strictEqual(labelOf(saved.config), "repo-a");
        // A client built before the setting sends no key: the stored label stays.
        const kept = yield* work.saveSource(owner, {
          sourceId: saved.sourceId,
          expectedVersion: saved.version,
          projectId: alpha,
          label: "Board",
          config: jiraConfig("ONE"),
        });
        assert.strictEqual(labelOf(kept.config), "repo-a");
        const cleared = yield* work.saveSource(owner, {
          sourceId: saved.sourceId,
          expectedVersion: kept.version,
          projectId: alpha,
          label: "Board",
          config: { ...jiraConfig("ONE"), label: "" } as WorkSourceConfig,
        });
        assert.isFalse("label" in cleared.config);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect(
    "keeps a source's item template on a save without it and clears it on an empty one",
    () => {
      const markdown = fakeAdapter("markdown");
      const harness = seeded(markdown.adapter);
      return Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const config = markdownConfig(".foredeck/work");
        const saved = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: { ...config, itemTemplate: "## Acceptance criteria" } as WorkSourceConfig,
        });
        assert.strictEqual(workSourceItemTemplate(saved.config), "## Acceptance criteria");
        // A client built before the setting sends no key: the stored template stays.
        const kept = yield* work.saveSource(owner, {
          sourceId: saved.sourceId,
          expectedVersion: saved.version,
          projectId: alpha,
          label: "Tasks",
          config,
        });
        assert.strictEqual(workSourceItemTemplate(kept.config), "## Acceptance criteria");
        const cleared = yield* work.saveSource(owner, {
          sourceId: saved.sourceId,
          expectedVersion: kept.version,
          projectId: alpha,
          label: "Tasks",
          config: { ...config, itemTemplate: "" } as WorkSourceConfig,
        });
        assert.isFalse("itemTemplate" in cleared.config);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect(
    "gives a labelled Jira source the labelled sources of its Jira project in every project",
    () => {
      const jira = fakeAdapter("jira");
      const harness = seeded(jira.adapter);
      harness.projects.set(beta, projectRow(beta, "/projects/beta"));
      return Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const save = (projectId: ProjectId, key: string, label?: string) =>
          work.saveSource(owner, {
            projectId,
            label: key,
            config: (label === undefined
              ? jiraConfig(key)
              : { ...jiraConfig(key), label }) as WorkSourceConfig,
            apiToken: "token-1",
          });
        const web = yield* save(alpha, "ONE", "repo-web");
        const api = yield* save(beta, "ONE", "repo-api");
        const lone = yield* save(alpha, "TWO", "repo-lone");
        const plain = yield* save(beta, "TWO");
        const repositoriesOf = (sourceId: WorkSourceId) =>
          work
            .resolveSource(sourceId, { interactive: true })
            .pipe(Effect.map((resolved) => resolved.runtime.repositories));

        assert.deepStrictEqual(yield* repositoriesOf(api.sourceId), [
          { sourceId: api.sourceId, projectId: beta, label: "repo-api" },
          { sourceId: web.sourceId, projectId: alpha, label: "repo-web" },
        ]);
        assert.deepStrictEqual(yield* repositoriesOf(lone.sourceId), [
          { sourceId: lone.sourceId, projectId: alpha, label: "repo-lone" },
        ]);
        assert.isUndefined(yield* repositoriesOf(plain.sourceId));

        // A disconnected sibling no longer names a repository.
        yield* work.disconnectSource(owner, { sourceId: web.sourceId });
        assert.deepStrictEqual(yield* repositoriesOf(api.sourceId), [
          { sourceId: api.sourceId, projectId: beta, label: "repo-api" },
        ]);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect(
    "shares one Jira token per site and account and releases it with the last source",
    () => {
      const jira = fakeAdapter("jira");
      const harness = seeded(jira.adapter);
      const name = WorkService.jiraSecretName("https://acme.atlassian.net", "me@acme.test");
      return Effect.gen(function* () {
        const work = yield* WorkService.WorkService;

        const one = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "ONE",
          config: jiraConfig("ONE"),
          apiToken: "token-1",
        });
        assert.deepStrictEqual(one.credential, { configured: true });
        assert.strictEqual(harness.secrets.get(name), "token-1");
        assert.deepStrictEqual(jira.tested.at(-1), {
          identity: "https://acme.atlassian.net/ONE",
          secret: "token-1",
        });

        // A second source on the same site and account reuses the stored token.
        const two = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "TWO",
          config: jiraConfig("TWO"),
        });
        assert.deepStrictEqual(two.credential, { configured: true });
        assert.deepStrictEqual(jira.tested.at(-1), {
          identity: "https://acme.atlassian.net/TWO",
          secret: "token-1",
        });

        // Another account has no token yet.
        const other = jiraConfig("THREE", "other@acme.test");
        assert.strictEqual(
          yield* failureOf(
            work.saveSource(owner, { projectId: alpha, label: "Other", config: other }),
          ),
          "WorkUnauthenticated",
        );
        assert.deepStrictEqual(yield* work.testSource(owner, { projectId: alpha, config: other }), {
          ok: false,
          message: "Jira needs an API token.",
        });
        assert.deepStrictEqual(
          yield* work.testSource(owner, { projectId: alpha, config: other, apiToken: "fresh" }),
          { ok: true, identity: "https://acme.atlassian.net/THREE" },
        );
        assert.strictEqual(
          harness.secrets.has(
            WorkService.jiraSecretName("https://acme.atlassian.net", "other@acme.test"),
          ),
          false,
        );
        // A stored source's token applies to its own test.
        assert.deepStrictEqual(
          yield* work.testSource(owner, {
            projectId: alpha,
            sourceId: two.sourceId,
            config: jiraConfig("TWO"),
          }),
          { ok: true, identity: "https://acme.atlassian.net/TWO" },
        );

        yield* work.disconnectSource(owner, { sourceId: one.sourceId });
        assert.strictEqual(harness.secrets.get(name), "token-1");
        yield* work.disconnectSource(owner, { sourceId: two.sourceId });
        assert.strictEqual(harness.secrets.has(name), false);

        // Restoring after the token went away no longer claims a credential.
        const back = yield* work.restoreSource(owner, { sourceId: one.sourceId });
        assert.deepStrictEqual(back.credential, { configured: false });
        const again = yield* work.saveSource(owner, {
          sourceId: one.sourceId,
          projectId: alpha,
          label: "ONE",
          config: jiraConfig("ONE"),
          apiToken: "token-2",
        });
        assert.deepStrictEqual(again.credential, { configured: true });
        const twoBack = yield* work.restoreSource(owner, { sourceId: two.sourceId });
        assert.deepStrictEqual(twoBack.credential, { configured: true });

        // Clearing drops the shared token for every source that used it, without a test.
        const testsBefore = jira.tested.length;
        const cleared = yield* work.saveSource(owner, {
          sourceId: two.sourceId,
          expectedVersion: twoBack.version,
          projectId: alpha,
          label: "TWO",
          config: jiraConfig("TWO"),
          credential: "clear",
        });
        assert.deepStrictEqual(cleared.credential, { configured: false });
        assert.strictEqual(jira.tested.length, testsBefore);
        assert.strictEqual(harness.secrets.has(name), false);
        const sources = yield* work.listSources(owner, {
          projectId: alpha,
          includeDisconnected: false,
        });
        assert.deepStrictEqual(
          sources.sources.map((source) => [source.credential.configured, source.health.status]),
          [
            [false, "auth_required"],
            [false, "auth_required"],
          ],
        );

        // One replacement, on either source, repairs every source on the site and account.
        const repaired = yield* work.saveSource(owner, {
          sourceId: one.sourceId,
          projectId: alpha,
          label: "ONE",
          config: jiraConfig("ONE"),
          apiToken: "token-3",
        });
        assert.deepStrictEqual(repaired.credential, { configured: true });
        const afterRepair = yield* work.listSources(owner, {
          projectId: alpha,
          includeDisconnected: false,
        });
        assert.deepStrictEqual(
          afterRepair.sources.map((source) => [source.credential.configured, source.health.status]),
          [
            [true, "ok"],
            [true, "ok"],
          ],
        );

        // A replacement the site refuses is never stored, so the working token survives.
        jira.fail = new WorkUnauthenticated({ detail: "Jira refused the token." });
        const two2 = afterRepair.sources.find((source) => source.sourceId === two.sourceId)!;
        assert.strictEqual(
          yield* failureOf(
            work.saveSource(owner, {
              sourceId: two.sourceId,
              expectedVersion: two2.version,
              projectId: alpha,
              label: "TWO",
              config: jiraConfig("TWO"),
              apiToken: "typo",
            }),
          ),
          "WorkUnauthenticated",
        );
        jira.fail = null;
        assert.strictEqual(harness.secrets.get(name), "token-3");
      }).pipe(Effect.provide(harness.layer));
    },
  );
});

describe("WorkService source identity", () => {
  it.effect("keeps a source's kind and project across saves", () => {
    const markdown = fakeAdapter("markdown");
    const jira = fakeAdapter("jira");
    const harness = seeded(markdown.adapter, jira.adapter);
    harness.projects.set(beta, projectRow(beta, "/projects/beta"));
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const store = yield* WorkSourceStore.WorkSourceStore;
      const saved = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const asJira = {
        sourceId: saved.sourceId,
        projectId: alpha,
        label: "Tasks",
        config: jiraConfig("ONE"),
      };
      assert.strictEqual(yield* failureOf(work.saveSource(owner, asJira)), "WorkInvalid");
      assert.strictEqual(
        yield* failureOf(
          work.saveSource(owner, {
            sourceId: saved.sourceId,
            projectId: beta,
            label: "Tasks",
            config: markdownConfig("tasks"),
          }),
        ),
        "WorkInvalid",
      );
      assert.strictEqual(
        yield* failureOf(
          work.saveSource(owner, {
            sourceId: WorkSourceId.make("00000000-0000-4000-8000-000000000000"),
            projectId: alpha,
            label: "Tasks",
            config: markdownConfig("tasks"),
          }),
        ),
        "WorkSourceNotFound",
      );
      // The store refuses a kind change on its own as well.
      const refused = yield* Effect.flip(
        store.update({ sourceId: saved.sourceId, config: jiraConfig("ONE"), identity: "x" }),
      );
      assert.strictEqual(refused._tag, "WorkConflict");
      assert.deepStrictEqual(jira.tested, []);
      assert.deepStrictEqual(markdown.prepared, ["tasks"]);
      const unchanged = yield* work.listSources(owner, {
        projectId: alpha,
        includeDisconnected: false,
      });
      assert.deepStrictEqual(
        unchanged.sources.map((s) => [s.kind, s.projectId, s.version]),
        [["markdown", alpha, 1]],
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("refuses a Markdown directory another source already covers", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const tasks = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("work/tasks"),
      });
      for (const directory of ["Work/Tasks", "work/tasks/done", "work"]) {
        assert.strictEqual(
          yield* failureOf(
            work.saveSource(owner, {
              projectId: alpha,
              label: "Again",
              config: markdownConfig(directory),
            }),
          ),
          "WorkConflict",
        );
      }
      const sibling = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Archive",
        config: markdownConfig("work/tasks-archive"),
      });
      assert.notStrictEqual(sibling.sourceId, tasks.sourceId);
      // A source may keep or move its own directory.
      const moved = yield* work.saveSource(owner, {
        sourceId: tasks.sourceId,
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("work/tasks"),
      });
      assert.strictEqual(moved.version, 2);
      assert.deepStrictEqual(markdown.prepared, ["work/tasks", "work/tasks-archive", "work/tasks"]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("releases a rotated account's token when nothing else uses it", () => {
    const jira = fakeAdapter("jira");
    const harness = seeded(jira.adapter);
    const first = WorkService.jiraSecretName("https://acme.atlassian.net", "me@acme.test");
    const second = WorkService.jiraSecretName("https://acme.atlassian.net", "other@acme.test");
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const one = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "ONE",
        config: jiraConfig("ONE"),
        apiToken: "token-1",
      });
      // A stale or duplicate save is refused before any token moves.
      assert.strictEqual(
        yield* failureOf(
          work.saveSource(owner, {
            sourceId: one.sourceId,
            expectedVersion: 99,
            projectId: alpha,
            label: "ONE",
            config: jiraConfig("ONE"),
            apiToken: "stale-token",
          }),
        ),
        "WorkSourceStale",
      );
      assert.strictEqual(
        yield* failureOf(
          work.saveSource(owner, {
            projectId: alpha,
            label: "Duplicate",
            config: jiraConfig("ONE"),
            apiToken: "duplicate-token",
          }),
        ),
        "WorkConflict",
      );
      assert.strictEqual(harness.secrets.get(first), "token-1");
      const rotated = yield* work.saveSource(owner, {
        sourceId: one.sourceId,
        projectId: alpha,
        label: "ONE",
        config: jiraConfig("ONE", "other@acme.test"),
        apiToken: "token-2",
      });
      assert.deepStrictEqual(rotated.credential, { configured: true });
      assert.strictEqual(harness.secrets.has(first), false);
      assert.strictEqual(harness.secrets.get(second), "token-2");
    }).pipe(Effect.provide(harness.layer));
  });
});

describe("WorkService items", () => {
  it.effect("serves reads from the epoch cache until a write or refresh moves it", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const query = { sourceId: source.sourceId, limit: 50 };

      const created = yield* work.createItem(owner, {
        sourceId: source.sourceId,
        title: "Write docs",
      });
      assert.strictEqual(created.title, "Write docs");
      assert.strictEqual(markdown.count("create"), 1);

      const first = yield* work.listItems(owner, query);
      assert.deepStrictEqual(
        first.items.map((item) => item.ref.itemId),
        [created.ref.itemId],
      );
      yield* work.listItems(owner, query);
      assert.strictEqual(markdown.count("list"), 1);
      const filtered = yield* work.listItems(owner, { ...query, statuses: ["done"] });
      assert.deepStrictEqual(filtered.items, []);
      assert.strictEqual(markdown.count("list"), 2);

      const pull = yield* Stream.toPull(work.subscribeRefreshes);
      const [initial] = yield* pull;
      // Only a Jira transition carries a comment; elsewhere it would be dropped unseen.
      assert.strictEqual(
        yield* failureOf(
          work.setStatus(owner, { ref: created.ref, status: "in_progress", comment: "Why." }),
        ),
        "WorkInvalid",
      );
      const moved = yield* work.setStatus(owner, { ref: created.ref, status: "in_progress" });
      assert.strictEqual(moved.status, "in_progress");
      const bumped = yield* pull;
      assert.isAbove(bumped[bumped.length - 1]!, initial);
      const after = yield* work.listItems(owner, query);
      assert.deepStrictEqual(
        after.items.map((item) => item.status),
        ["in_progress"],
      );
      assert.strictEqual(markdown.count("list"), 3);

      yield* work.refresh(owner, {});
      yield* work.listItems(owner, query);
      assert.strictEqual(markdown.count("list"), 4);

      const detail = yield* work.getItem(owner, { ref: created.ref });
      yield* work.getItem(owner, { ref: created.ref });
      assert.strictEqual(markdown.count(`get:${created.ref.itemId}`), 1);
      assert.strictEqual(detail.status, "in_progress");
      assert.deepStrictEqual(detail.links, []);
      assert.deepStrictEqual(detail.capabilities, markdown.adapter.capabilities);
      assert.strictEqual(
        yield* failureOf(
          work.getItem(owner, {
            ref: { sourceId: source.sourceId, itemId: WorkItemId.make("item-404") },
          }),
        ),
        "WorkItemNotFound",
      );

      const snapshots = yield* work.snapshots(source.sourceId, [
        created.ref.itemId,
        WorkItemId.make("item-404"),
      ]);
      assert.deepStrictEqual(
        snapshots.map((item) => item.ref.itemId),
        [created.ref.itemId],
      );
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("refuses a list by parent from a source that cannot filter by parent", () => {
    const jira = fakeAdapter("jira");
    const markdown = fakeAdapter("markdown");
    const harness = seeded(jira.adapter, { ...markdown.adapter, listsByParent: true });
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const issues = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Issues",
        config: jiraConfig("PROJ"),
        apiToken: "token-1",
      });
      const tasks = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const parent = WorkItemId.make("fd-aaaaaa");
      assert.strictEqual(
        yield* failureOf(work.listItems(owner, { sourceId: issues.sourceId, limit: 50, parent })),
        "WorkUnsupported",
      );
      assert.strictEqual(jira.count("list"), 0);
      yield* work.listItems(owner, { sourceId: tasks.sourceId, limit: 50, parent });
      assert.strictEqual(markdown.count("list"), 1);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("refuses a list narrowed by a filter its source's capabilities do not name", () => {
    const jira = fakeAdapter("jira");
    const sentry = fakeAdapter("sentry");
    const harness = seeded(
      {
        ...jira.adapter,
        capabilities: { ...jira.adapter.capabilities, filters: ["assignee", "type", "status"] },
      },
      sentry.adapter,
    );
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const issues = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Issues",
        config: jiraConfig("PROJ"),
        apiToken: "token-1",
      });
      const errors = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Errors",
        config: {
          kind: "sentry",
          baseUrl: "https://sentry.io",
          organization: "acme",
          projects: ["web"],
          query: "is:unresolved",
        },
        apiToken: "token-2",
      });
      const refused = yield* Effect.flip(
        work.listItems(owner, { sourceId: errors.sourceId, limit: 50, types: ["Bug"] }),
      );
      assert.strictEqual(refused._tag, "WorkUnsupported");
      assert.include(refused.message, "issue type");
      assert.strictEqual(sentry.count("list"), 0);
      yield* work.listItems(owner, {
        sourceId: issues.sourceId,
        limit: 50,
        assignedTo: null,
        types: ["Bug"],
        statusNames: ["In Review"],
      });
      assert.strictEqual(jira.count("list"), 1);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("polls a source that cannot watch itself and reports only a changed page", () => {
    const github = fakeAdapter("github");
    const harness = seeded(github.adapter);
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const issues = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Issues",
        config: { kind: "github", host: "github.com", owner: "acme", name: "app" },
      });
      const issue = yield* work.createItem(owner, { sourceId: issues.sourceId, title: "Issue" });
      const epoch = work.subscribeRefreshes.pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.map(([value]) => value!),
      );

      // The first read records the page; an unchanged one after it wakes nobody.
      const before = yield* epoch;
      yield* work.pollSources;
      yield* work.pollSources;
      assert.strictEqual(github.count("list"), 2);
      assert.strictEqual(yield* epoch, before);

      // Someone relabels the issue on the host: the next poll sees it, the one after is quiet.
      github.edit(issue.ref.itemId, { labels: ["autopilot"] });
      yield* work.pollSources;
      const after = yield* epoch;
      assert.isAbove(after, before);
      const listed = yield* work.listItems(owner, { sourceId: issues.sourceId, limit: 50 });
      assert.deepStrictEqual(listed.items[0]?.labels, ["autopilot"]);
      yield* work.pollSources;
      assert.strictEqual(yield* epoch, after);

      // A host that cannot be read fails no poll, and its return is not read as a change.
      github.fail = new WorkUnauthenticated({ detail: "signed out" });
      yield* work.pollSources;
      github.fail = null;
      yield* work.pollSources;
      const recovered = yield* epoch;
      yield* work.pollSources;
      assert.strictEqual(yield* epoch, recovered);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "drops only the changed source's cached reads, while every change wakes clients",
    () => {
      const markdown = fakeAdapter("markdown");
      const github = fakeAdapter("github");
      const harness = seeded(markdown.adapter, github.adapter);
      return Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const tasks = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const issues = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Issues",
          config: { kind: "github", host: "github.com", owner: "acme", name: "app" },
        });
        const task = yield* work.createItem(owner, { sourceId: tasks.sourceId, title: "Task" });
        yield* work.createItem(owner, { sourceId: issues.sourceId, title: "Issue" });
        const read = Effect.all([
          work.listItems(owner, { sourceId: tasks.sourceId, limit: 50 }),
          work.listItems(owner, { sourceId: issues.sourceId, limit: 50 }),
        ]);
        yield* read;
        assert.deepStrictEqual([markdown.count("list"), github.count("list")], [1, 1]);

        const pull = yield* Stream.toPull(work.subscribeRefreshes);
        const [initial] = yield* pull;
        yield* work.setStatus(owner, { ref: task.ref, status: "in_progress" });
        const bumped = yield* pull;
        assert.isAbove(bumped.at(-1)!, initial!);
        yield* read;
        assert.deepStrictEqual([markdown.count("list"), github.count("list")], [2, 1]);

        // A refresh names what it drops: one source, or a project's sources.
        yield* work.refresh(owner, { sourceId: issues.sourceId });
        yield* read;
        assert.deepStrictEqual([markdown.count("list"), github.count("list")], [2, 2]);
        yield* work.refresh(owner, { projectId: alpha });
        yield* read;
        assert.deepStrictEqual([markdown.count("list"), github.count("list")], [3, 3]);
        yield* work.refresh(owner, {});
        yield* read;
        assert.deepStrictEqual([markdown.count("list"), github.count("list")], [4, 4]);
      }).pipe(Effect.scoped, Effect.provide(harness.layer));
    },
  );

  it.effect("replays retried creates and comments and attributes what agents post", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const sourceId = source.sourceId;

      const once = yield* work.createItem(owner, {
        sourceId,
        title: "Once",
        clientRequestId: "req-1",
      });
      const retried = yield* work.createItem(owner, {
        sourceId,
        title: "Once",
        clientRequestId: "req-1",
      });
      assert.deepStrictEqual(retried, once);
      assert.strictEqual(markdown.count("create"), 1);
      // Replays are per caller.
      const byAgent = yield* work.createItem(agent, {
        sourceId,
        title: "Once",
        clientRequestId: "req-1",
      });
      assert.notStrictEqual(byAgent.ref.itemId, once.ref.itemId);
      assert.strictEqual(markdown.count("create"), 2);

      // A retry that lands while the first attempt is still running shares its outcome.
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      markdown.createGate = { entered, release };
      const slow = { sourceId, title: "Slow", clientRequestId: "slow-1" };
      const first = yield* Effect.forkChild(work.createItem(owner, slow));
      yield* Deferred.await(entered);
      const second = yield* Effect.forkChild(work.createItem(owner, slow));
      yield* Deferred.succeed(release, undefined);
      assert.deepStrictEqual(yield* Fiber.join(second), yield* Fiber.join(first));
      markdown.createGate = null;
      assert.strictEqual(markdown.count("create"), 3);

      // A cancelled first attempt (the client dropped) does not pin its request id.
      const enteredAgain = yield* Deferred.make<void>();
      const releaseAgain = yield* Deferred.make<void>();
      markdown.createGate = { entered: enteredAgain, release: releaseAgain };
      const dropped = { sourceId, title: "Dropped", clientRequestId: "dropped-1" };
      const cancelled = yield* Effect.forkChild(work.createItem(owner, dropped));
      yield* Deferred.await(enteredAgain);
      yield* Fiber.interrupt(cancelled);
      markdown.createGate = null;
      const afterCancel = yield* work.createItem(owner, dropped);
      assert.strictEqual(afterCancel.title, "Dropped");
      assert.strictEqual(markdown.count("create"), 5);

      assert.deepStrictEqual(yield* work.addComment(owner, { ref: once.ref, body: "Looks good" }), {
        commentId: "comment-1",
      });
      const posted = yield* work.addComment(agent, {
        ref: once.ref,
        body: "Done, @claude please review",
        clientRequestId: "comment-1",
      });
      assert.deepStrictEqual(
        yield* work.addComment(agent, {
          ref: once.ref,
          body: "Done, @claude please review",
          clientRequestId: "comment-1",
        }),
        posted,
      );
      assert.strictEqual(
        yield* failureOf(work.addComment(owner, { ref: once.ref, body: "   " })),
        "WorkInvalid",
      );
      assert.strictEqual(
        yield* failureOf(work.addComment(agent, { ref: once.ref, body: "x".repeat(4_001) })),
        "WorkInvalid",
      );
      yield* work.addComment(owner, { ref: once.ref, body: "y".repeat(4_001) });
      assert.strictEqual(markdown.comments.length, 3);
      assert.deepStrictEqual(markdown.comments[0], {
        itemId: once.ref.itemId,
        body: "Looks good",
        actorId: "session:owner",
      });
      const agentComment = markdown.comments[1]!;
      assert.strictEqual(agentComment.actorId, "thread:thread-1");
      assert.isTrue(
        agentComment.body.endsWith("— posted by Thread 1 via Foredeck (thread thread-1)"),
      );
      assert.isTrue(agentComment.body.includes("`@claude`"));

      assert.strictEqual(
        yield* failureOf(work.updateItem(owner, { ref: once.ref, title: "Renamed" })),
        "WorkInvalid",
      );
      const renamed = yield* work.updateItem(owner, {
        ref: once.ref,
        title: "Renamed",
        expectedRevision: once.revision,
      });
      assert.strictEqual(renamed.title, "Renamed");
      assert.notStrictEqual(renamed.revision, once.revision);
      // Field-only edits need no revision.
      const relabeled = yield* work.updateItem(owner, { ref: once.ref, assignee: null });
      assert.strictEqual(relabeled.title, "Renamed");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("tracks source health from the latest source call", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const query = { sourceId: source.sourceId, limit: 50 };
      const health = work
        .listSources(owner, { projectId: alpha, includeDisconnected: false })
        .pipe(Effect.map((result) => result.sources[0]?.health));

      markdown.fail = new WorkUnauthenticated({ detail: "Token expired." });
      assert.strictEqual(yield* failureOf(work.listItems(owner, query)), "WorkUnauthenticated");
      assert.deepStrictEqual(yield* health, { status: "auth_required", message: "Token expired." });

      markdown.fail = new WorkRateLimited({ retryAt: "2026-10-21T10:00:00.000Z" });
      yield* work.refresh(owner, {});
      assert.strictEqual(yield* failureOf(work.listItems(owner, query)), "WorkRateLimited");
      assert.deepStrictEqual(yield* health, {
        status: "rate_limited",
        message: "The source is rate limiting requests until 2026-10-21T10:00:00.000Z.",
        retryAt: "2026-10-21T10:00:00.000Z",
      });

      markdown.fail = null;
      yield* work.refresh(owner, {});
      yield* work.listItems(owner, query);
      assert.deepStrictEqual(yield* health, { status: "ok" });
    }).pipe(Effect.provide(harness.layer));
  });
});

describe("WorkService stale writes", () => {
  it.effect("drops cached reads when a write finds the item changed at its source", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
      const cached = yield* work.getItem(owner, { ref: item.ref });
      // Someone edits the task behind Work's cache (a tracker client, an agent's own tool).
      const { adapter, runtime } = yield* work.resolveSource(item.ref.sourceId);
      const outside = yield* adapter.update(
        runtime,
        { ref: item.ref, title: "Changed elsewhere", expectedRevision: cached.revision },
        owner,
      );
      assert.strictEqual((yield* work.getItem(owner, { ref: item.ref })).revision, cached.revision);

      assert.strictEqual(
        yield* failureOf(
          work.updateItem(owner, {
            ref: item.ref,
            title: "Mine",
            expectedRevision: cached.revision,
          }),
        ),
        "WorkStale",
      );
      // The reload a conflict asks for now shows the current version.
      const reloaded = yield* work.getItem(owner, { ref: item.ref });
      assert.strictEqual(reloaded.revision, outside.revision);
      assert.strictEqual(reloaded.title, "Changed elsewhere");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("refuses to save back a body its source served cut at the wire cap", () => {
    const github = fakeAdapter("github");
    const harness = seeded(github.adapter);
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Issues",
        config: { kind: "github", host: "github.com", owner: "acme", name: "app" },
      });
      const item = yield* work.createItem(owner, {
        sourceId: source.sourceId,
        title: "Long",
        body: "x".repeat(70_000),
      });
      const served = yield* work.getItem(owner, { ref: item.ref });
      assert.isTrue(served.bodyTruncated);
      assert.strictEqual(
        yield* failureOf(
          work.updateItem(owner, {
            ref: item.ref,
            body: served.body,
            expectedRevision: served.revision,
          }),
        ),
        "WorkUnsupported",
      );
      assert.strictEqual(github.count("update"), 0);
      // A title edit leaves the body alone, so it still saves.
      yield* work.updateItem(owner, {
        ref: item.ref,
        title: "Long, renamed",
        expectedRevision: served.revision,
      });
      assert.strictEqual(github.count("update"), 1);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe("WorkService links", () => {
  it.effect(
    "an item's detail lists a settled thread's link, marked, and leaves out kept-out threads",
    () => {
      const markdown = fakeAdapter("markdown");
      const harness = seeded(markdown.adapter);
      const open = ThreadId.make("thread-open");
      const settled = ThreadId.make("thread-settled");
      const settledArchived = ThreadId.make("thread-settled-archived");
      const settledDeleted = ThreadId.make("thread-settled-deleted");
      const when = DateTime.makeUnsafe(at);
      for (const threadId of [open, settled, settledArchived, settledDeleted]) {
        harness.threads.set(threadId, threadShell(threadId, alpha));
      }
      return Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const store = yield* WorkLinkStore.WorkLinkStore;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const { ref } = yield* work.createItem(owner, {
          sourceId: source.sourceId,
          title: "Ship it",
        });
        for (const threadId of [open, settled, settledArchived, settledDeleted]) {
          yield* work.setLink(owner, { ref, threadId, action: "link" });
        }
        // The threads settle, as a merged delivery's do; two are then archived or deleted.
        for (const threadId of [settled, settledArchived, settledDeleted]) {
          harness.threads.set(threadId, threadShell(threadId, alpha, { settledAt: when }));
          assert.isTrue(yield* store.settle(ref.sourceId, ref.itemId, threadId));
        }
        harness.threads.set(
          settledArchived,
          threadShell(settledArchived, alpha, { settledAt: when, archivedAt: when }),
        );
        harness.threads.set(
          settledDeleted,
          threadShell(settledDeleted, alpha, { settledAt: when, deletedAt: when }),
        );

        const detail = yield* work.getItem(owner, { ref });
        assert.deepStrictEqual(
          detail.links.map((link) => [link.threadId, link.settledAt !== undefined]).sort(),
          [
            [open, false],
            [settled, true],
          ],
        );
        assert.isUndefined(detail.links.find((link) => link.threadId === open)?.settledAt);
        // The other listings still show live links only.
        assert.deepStrictEqual(
          (yield* work.listLinks(owner, { ref })).links.map((link) => link.threadId),
          [open],
        );
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("links items to live threads and lists only open links by default", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    const open = ThreadId.make("thread-open");
    const settled = ThreadId.make("thread-settled");
    const archived = ThreadId.make("thread-archived");
    const deleted = ThreadId.make("thread-deleted");
    const when = DateTime.makeUnsafe(at);
    harness.threads.set(open, threadShell(open, alpha));
    harness.threads.set(settled, threadShell(settled, alpha, { settledAt: when }));
    harness.threads.set(archived, threadShell(archived, alpha, { archivedAt: when }));
    harness.threads.set(deleted, threadShell(deleted, alpha, { deletedAt: when }));
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship it" });
      const ref = item.ref;

      assert.deepStrictEqual(yield* work.setLink(owner, { ref, threadId: open, action: "link" }), {
        linked: true,
      });
      yield* work.setLink(agent, { ref, threadId: settled, action: "link" });
      yield* work.setLink(owner, { ref, threadId: archived, action: "link" });
      // Linking twice changes nothing.
      yield* work.setLink(owner, { ref, threadId: open, action: "link" });
      assert.strictEqual(
        yield* failureOf(work.setLink(owner, { ref, threadId: deleted, action: "link" })),
        "WorkInvalid",
      );
      assert.strictEqual(
        yield* failureOf(
          work.setLink(owner, { ref, threadId: ThreadId.make("thread-none"), action: "link" }),
        ),
        "WorkInvalid",
      );
      assert.strictEqual(
        yield* failureOf(
          work.setLink(owner, {
            ref: { sourceId: source.sourceId, itemId: WorkItemId.make("item-404") },
            threadId: open,
            action: "link",
          }),
        ),
        "WorkItemNotFound",
      );

      const byItem = yield* work.listLinks(owner, { ref });
      assert.deepStrictEqual(byItem.links.map((link) => [link.threadId, link.source]).sort(), [
        [archived, "manual"],
        [open, "manual"],
        [settled, "agent"],
      ]);
      assert.deepStrictEqual(byItem.links[0]?.snapshot, {
        key: item.key,
        title: "Ship it",
        status: "todo",
        url: null,
        revision: item.revision,
        autoStarted: false,
        scopeFingerprint: workItemScopeFingerprint(yield* work.getItem(owner, { ref })),
      });
      assert.isNull(byItem.links[0]?.run);

      const everywhere = yield* work.listLinks(owner, {});
      assert.deepStrictEqual(
        everywhere.links.map((link) => link.threadId),
        [open],
      );
      assert.isFalse(everywhere.truncated);
      assert.deepStrictEqual(
        (yield* work.listLinks(owner, { threadId: settled })).links.map((link) => link.threadId),
        [settled],
      );
      assert.strictEqual((yield* work.listLinks(owner, { projectId: alpha })).links.length, 3);
      assert.strictEqual((yield* work.listLinks(owner, { projectId: beta })).links.length, 0);
      assert.strictEqual((yield* work.getItem(owner, { ref })).links.length, 3);

      assert.deepStrictEqual(
        yield* work.setLink(owner, { ref, threadId: open, action: "unlink" }),
        {
          linked: false,
        },
      );
      assert.deepStrictEqual((yield* work.listLinks(owner, { threadId: open })).links, []);
      assert.deepStrictEqual((yield* work.listLinks(owner, {})).links, []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("returns a Factory link's origin and leaves it off Work's own links", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    const manual = ThreadId.make("thread-manual");
    const factory = ThreadId.make("thread-factory");
    harness.threads.set(manual, threadShell(manual, alpha));
    harness.threads.set(factory, threadShell(factory, alpha));
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const store = yield* WorkLinkStore.WorkLinkStore;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship it" });
      yield* work.setLink(owner, { ref: item.ref, threadId: manual, action: "link" });
      yield* store.link({
        ...item.ref,
        threadId: factory,
        source: "started",
        origin: "factory",
        snapshot: {
          key: item.key,
          title: item.title,
          status: item.status,
          url: item.url,
          revision: item.revision,
          autoStarted: true,
        },
      });

      const origins = (result: { readonly links: ReadonlyArray<WorkThreadLink> }) =>
        result.links
          .map((link) => [link.threadId, "origin" in link ? link.origin : "absent"])
          .sort();
      const expected = [
        [factory, "factory"],
        [manual, "absent"],
      ];
      assert.deepStrictEqual(origins(yield* work.listLinks(owner, { ref: item.ref })), expected);
      assert.deepStrictEqual(origins(yield* work.listLinks(owner, { projectId: alpha })), expected);
      assert.deepStrictEqual(origins(yield* work.listLinks(owner, {})), expected);
      assert.deepStrictEqual(origins(yield* work.getItem(owner, { ref: item.ref })), expected);
      assert.deepStrictEqual(origins(yield* work.listLinks(owner, { threadId: factory })), [
        [factory, "factory"],
      ]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("retires a project's sources with their links and token", () => {
    const markdown = fakeAdapter("markdown");
    const jira = fakeAdapter("jira");
    const harness = seeded(markdown.adapter, jira.adapter);
    harness.projects.set(beta, projectRow(beta, "/projects/beta"));
    const thread = ThreadId.make("thread-open");
    harness.threads.set(thread, threadShell(thread, alpha));
    const name = WorkService.jiraSecretName("https://acme.atlassian.net", "me@acme.test");
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const tasks = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      yield* work.saveSource(owner, {
        projectId: alpha,
        label: "ONE",
        config: jiraConfig("ONE"),
        apiToken: "token",
      });
      yield* work.saveSource(owner, { projectId: beta, label: "TWO", config: jiraConfig("TWO") });
      const item = yield* work.createItem(owner, { sourceId: tasks.sourceId, title: "Ship it" });
      yield* work.setLink(owner, { ref: item.ref, threadId: thread, action: "link" });
      // A source disconnected before its project goes still loses its links with it.
      yield* work.disconnectSource(owner, { sourceId: tasks.sourceId });
      assert.strictEqual((yield* work.listLinks(owner, { projectId: alpha })).links.length, 1);

      yield* work.retireProject(alpha);
      const retired = yield* work.listSources(owner, {
        projectId: alpha,
        includeDisconnected: true,
      });
      assert.deepStrictEqual(
        retired.sources.map((source) => source.state),
        ["disconnected", "disconnected"],
      );
      assert.deepStrictEqual(
        yield* work.listSources(owner, { projectId: alpha, includeDisconnected: false }),
        { sources: [] },
      );
      assert.deepStrictEqual((yield* work.listLinks(owner, { projectId: alpha })).links, []);
      // Beta still uses the token.
      assert.strictEqual(harness.secrets.get(name), "token");

      yield* work.retireProject(beta);
      assert.strictEqual(harness.secrets.has(name), false);
      // A project without sources is nothing to retire.
      yield* work.retireProject(ProjectId.make("project-empty"));
    }).pipe(Effect.provide(harness.layer));
  });
});

describe("WorkService held results", () => {
  it.effect("holds an item until its owner acts, whoever else moves it", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const config = markdownConfig("tasks");
      const source = yield* work.saveSource(owner, { projectId: alpha, label: "Tasks", config });
      const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
      const thread = ThreadId.make("thread-ended");
      const held = work
        .listItems(owner, { sourceId: source.sourceId, limit: 50 })
        .pipe(Effect.map(({ items }) => workItemHeld(items[0]!)));
      const ended = work.holdThreadResult({
        ref: item.ref,
        threadId: thread,
        runStatus: "completed",
        at,
      });

      yield* ended;
      assert.isTrue(yield* held);
      // An agent moving an open item is not the owner's answer; one closing it ends the wait.
      yield* work.setStatus(agent, { ref: item.ref, status: "in_progress" });
      assert.isTrue(yield* held);
      yield* work.setStatus(agent, { ref: item.ref, status: "done" });
      yield* work.setStatus(agent, { ref: item.ref, status: "todo" });
      assert.isFalse(yield* held);

      // The owner's own status change answers it, whatever the status.
      yield* ended;
      yield* work.setStatus(owner, { ref: item.ref, status: "in_progress" });
      assert.isFalse(yield* held);

      // A run that ends on an item already closed leaves nothing to wait on.
      yield* work.setStatus(agent, { ref: item.ref, status: "cancelled" });
      yield* ended;
      yield* work.setStatus(agent, { ref: item.ref, status: "todo" });
      assert.isFalse(yield* held);

      // A source disconnected and added again comes back under its id with nothing held.
      yield* ended;
      yield* work.disconnectSource(owner, { sourceId: source.sourceId });
      const again = yield* work.saveSource(owner, { projectId: alpha, label: "Tasks", config });
      assert.strictEqual(again.sourceId, source.sourceId);
      assert.isFalse(yield* held);
    }).pipe(Effect.provide(harness.layer));
  });
  it.effect("marks an item a thread worked on, its link settled, on every read", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    const thread = ThreadId.make("thread-worked");
    harness.threads.set(thread, threadShell(thread, alpha));
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const store = yield* WorkLinkStore.WorkLinkStore;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const worked = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Worked" });
      const byHand = yield* work.createItem(owner, { sourceId: source.sourceId, title: "By hand" });
      for (const ref of [worked.ref, byHand.ref]) {
        yield* work.setStatus(owner, { ref, status: "in_progress" });
      }
      yield* work.setLink(owner, { ref: worked.ref, threadId: thread, action: "link" });
      // The thread settles: its link leaves the project's link list, which the list surfaces read.
      assert.isTrue(yield* store.settle(worked.ref.sourceId, worked.ref.itemId, thread));
      assert.deepStrictEqual((yield* work.listLinks(owner, { projectId: alpha })).links, []);

      const waiting = (item: { readonly status: string; readonly worked?: boolean }) =>
        workItemWaiting(item, undefined, () => "missing");
      const listed = (yield* work.listItems(owner, { sourceId: source.sourceId, limit: 50 })).items;
      const open = (yield* work.openItems(owner, { sourceId: source.sourceId })).items;
      for (const items of [listed, open]) {
        const of = (ref: WorkItemRef) => items.find((item) => item.ref.itemId === ref.itemId)!;
        assert.isTrue(of(worked.ref).worked);
        assert.strictEqual(waiting(of(worked.ref)), "unattended");
        assert.isUndefined(of(byHand.ref).worked);
        assert.isNull(waiting(of(byHand.ref)));
      }
      assert.isTrue((yield* work.getItem(owner, { ref: worked.ref })).worked);
      assert.isUndefined((yield* work.getItem(owner, { ref: byHand.ref })).worked);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe("WorkService links for other modules", () => {
  it.effect("links a launch's thread with its origin under the item's canonical ref, once", () => {
    const jira = fakeAdapter("jira", { mintId: (n) => `ONE-${n}` });
    const harness = seeded(jira.adapter);
    const thread = ThreadId.make("thread-factory");
    const launch = Effect.sync(() => {
      harness.threads.set(thread, threadShell(thread, alpha));
      return thread;
    });
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "ONE",
        config: jiraConfig("ONE"),
        apiToken: "token",
      });
      const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship it" });
      assert.strictEqual(item.ref.itemId, "ONE-1");
      // The caller reads the item before it launches the thread, as Factory does.
      yield* work.getItem(reader, { ref: item.ref });

      // Another spelling of the item, then a retry: one link, keyed on Work's spelling.
      const spelled = { sourceId: item.ref.sourceId, itemId: WorkItemId.make("one-1") };
      const input = { threadId: thread, origin: "factory" } as const;
      assert.strictEqual(yield* work.linkLaunch({ ...input, ref: spelled }, launch), thread);
      // The snapshot came from the read the caller had just made.
      assert.strictEqual(jira.count("get:ONE-1"), 1);
      yield* work.linkLaunch({ ...input, ref: item.ref }, launch);

      const { links } = yield* work.listLinks(owner, { threadId: thread });
      assert.deepStrictEqual(
        links.map((link) => [link.ref, link.source, link.origin, link.snapshot, link.run]),
        [
          [
            item.ref,
            "started",
            "factory",
            {
              key: item.key,
              title: "Ship it",
              status: "todo",
              url: null,
              revision: item.revision,
              autoStarted: false,
              scopeFingerprint: workItemScopeFingerprint(
                yield* work.getItem(reader, { ref: item.ref }),
              ),
            },
            null,
          ],
        ],
      );
      assert.deepStrictEqual((yield* work.listLinks(owner, { ref: spelled })).links, links);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "links before the launch runs and unlinks a launch that ends without its thread",
    () => {
      const markdown = fakeAdapter("markdown");
      const harness = seeded(markdown.adapter);
      const thread = ThreadId.make("thread-factory");
      return Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const { ref } = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
        const linkLaunch = <A, E>(launch: Effect.Effect<A, E>) =>
          work.linkLaunch({ ref, threadId: thread, origin: "factory" }, launch);
        const linked = work
          .listLinks(owner, { ref })
          .pipe(Effect.map(({ links }) => links.map((link) => [link.threadId, link.origin])));
        const failed = { _tag: "LaunchFailed" } as const;

        // The launch runs with its link written and reserved; failing before its thread exists
        // removes the link.
        const seen: Array<unknown> = [];
        const observe = Effect.all([linked, work.isLaunching(thread)]).pipe(
          Effect.flatMap((state) => Effect.sync(() => seen.push(state))),
        );
        const failure = yield* Effect.flip(
          linkLaunch(observe.pipe(Effect.andThen(Effect.fail(failed)))),
        );
        assert.deepStrictEqual(failure, failed);
        assert.deepStrictEqual(seen, [[[[thread, "factory"]], true]]);
        assert.deepStrictEqual(yield* linked, []);
        assert.isFalse(yield* work.isLaunching(thread));

        // So does a caller going away while the launch runs.
        const entered = yield* Deferred.make<void>();
        const hanging = yield* Effect.forkChild(
          linkLaunch(Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never))),
        );
        yield* Deferred.await(entered);
        yield* Fiber.interrupt(hanging);
        assert.deepStrictEqual(yield* linked, []);

        // A launch that fails once its thread exists keeps the link, as Work's own starts do.
        const created = Effect.sync(() => harness.threads.set(thread, threadShell(thread, alpha)));
        yield* Effect.flip(linkLaunch(created.pipe(Effect.andThen(Effect.fail(failed)))));
        assert.deepStrictEqual(yield* linked, [[thread, "factory"]]);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("keeps a Factory link through the sweep and records its run's end", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    const factory = ThreadId.make("thread-factory");
    const manual = ThreadId.make("thread-manual");
    harness.threads.set(manual, threadShell(manual, alpha));
    // The sweep alone; its event tails are never started.
    const layer = WorkSyncReactor.layer.pipe(
      Layer.provide(
        Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
          eventLogId: "test-log",
          holdsCursor: () => true,
        }),
      ),
      Layer.provide(Layer.mock(Orchestrator.OrchestratorV2)({})),
      Layer.provideMerge(harness.layer),
    );
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const reactor = yield* WorkSyncReactor.WorkSyncReactor;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const { ref } = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
      yield* work.linkLaunch(
        { ref, threadId: factory, origin: "factory" },
        Effect.sync(() => harness.threads.set(factory, threadShell(factory, alpha))),
      );
      yield* work.setLink(owner, { ref, threadId: manual, action: "link" });
      const links = work
        .listLinks(owner, { ref })
        .pipe(
          Effect.map(({ links }) =>
            links.map((link) => [link.threadId, link.origin ?? null, link.run]).sort(),
          ),
        );

      // The same sweep drops the link whose thread went away.
      harness.threads.set(
        manual,
        threadShell(manual, alpha, { deletedAt: DateTime.makeUnsafe(at) }),
      );
      yield* reactor.sweepLinks;
      yield* reactor.drain;
      assert.deepStrictEqual(yield* links, [[factory, "factory", null]]);

      // The Factory thread's run ended while nothing was listening.
      const runId = RunId.make("run-1");
      harness.threads.set(
        factory,
        threadShell(factory, alpha, { activeRunId: null, latestRunId: runId }),
      );
      harness.runs.set(factory, [
        {
          id: runId,
          status: "completed",
          completedAt: DateTime.makeUnsafe(at),
          requestedAt: DateTime.makeUnsafe(at),
        },
      ]);
      yield* reactor.sweepLinks;
      yield* reactor.drain;
      assert.deepStrictEqual(yield* links, [[factory, "factory", { status: "completed", at }]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("records the end of a run that ended before its launch returned", () => {
    const markdown = fakeAdapter("markdown");
    const harness = seeded(markdown.adapter);
    const thread = ThreadId.make("thread-factory");
    const runId = RunId.make("run-1");
    const layer = WorkSyncReactor.layer.pipe(
      Layer.provide(
        Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
          eventLogId: "test-log",
          holdsCursor: () => true,
        }),
      ),
      Layer.provide(Layer.mock(Orchestrator.OrchestratorV2)({})),
      Layer.provideMerge(harness.layer),
    );
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const reactor = yield* WorkSyncReactor.WorkSyncReactor;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const { ref } = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
      // The thread's preparation fails its run in the background, and time moves on before the
      // launch returns.
      const ended = yield* DateTime.now;
      yield* work.linkLaunch(
        { ref, threadId: thread, origin: "factory" },
        Effect.gen(function* () {
          harness.threads.set(
            thread,
            threadShell(thread, alpha, { activeRunId: null, latestRunId: runId }),
          );
          harness.runs.set(thread, [
            { id: runId, status: "failed", completedAt: ended, requestedAt: ended },
          ]);
          yield* TestClock.adjust("1 minute");
        }),
      );

      yield* reactor.sweepLinks;
      yield* reactor.drain;
      const { links } = yield* work.listLinks(owner, { ref });
      assert.deepStrictEqual(
        links.map((link) => [link.threadId, link.run]),
        [[thread, { status: "failed", at: DateTime.formatIso(ended) }]],
      );
    }).pipe(Effect.provide(layer));
  });

  describe("a Factory launch on a Markdown source set to start on launch", () => {
    const thread = ThreadId.make("thread-factory");

    /** Creates an item, lets `prepare` move it, reads it as Factory does, then launches. */
    const launching = (options: {
      readonly autoStart?: boolean;
      readonly prepare?: (
        work: WorkService.WorkService["Service"],
        ref: WorkItemRef,
      ) => Effect.Effect<unknown, WorkDomainError>;
      readonly during?: (
        work: WorkService.WorkService["Service"],
        ref: WorkItemRef,
      ) => Effect.Effect<unknown, WorkDomainError>;
      readonly wrap?: (adapter: WorkSourceAdapter) => WorkSourceAdapter;
    }) => {
      const markdown = fakeAdapter("markdown");
      const harness = seeded(options.wrap?.(markdown.adapter) ?? markdown.adapter);
      const run = Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: { kind: "markdown", directory: "tasks", autoStart: options.autoStart ?? true },
        });
        const { ref } = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
        if (options.prepare) yield* options.prepare(work, ref);
        const before = yield* work.getItem(reader, { ref });
        const launch = () =>
          work.linkLaunch(
            { ref, threadId: thread, origin: "factory" },
            Effect.gen(function* () {
              if (options.during) yield* options.during(work, ref);
              harness.threads.set(thread, threadShell(thread, alpha));
            }),
          );
        yield* launch();
        const status = () => work.getItem(reader, { ref }).pipe(Effect.map((item) => item.status));
        const snapshot = () =>
          work
            .listLinks(owner, { threadId: thread })
            .pipe(Effect.map(({ links }) => links[0]?.snapshot));
        return { work, ref, before, launch, status, snapshot };
      });
      return { markdown, harness, run };
    };

    it.effect("moves a todo item to in progress and marks the link auto-started", () => {
      const { markdown, harness, run } = launching({});
      return Effect.gen(function* () {
        const { before, status, snapshot } = yield* run;
        assert.strictEqual(before.status, "todo");
        assert.strictEqual(yield* status(), "in_progress");
        assert.strictEqual(markdown.count("setStatus"), 1);
        const link = yield* snapshot();
        assert.strictEqual(link?.status, "in_progress");
        assert.strictEqual(link?.autoStarted, true);
        assert.strictEqual(link?.revision, `${before.revision}+`);
        assert.isUndefined(link?.mode);
        assert.isDefined(before.scopeFingerprint);
        assert.strictEqual(link?.scopeFingerprint, before.scopeFingerprint);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("leaves the item todo when the source does not start items on launch", () => {
      const { markdown, harness, run } = launching({ autoStart: false });
      return Effect.gen(function* () {
        const { status, snapshot } = yield* run;
        assert.strictEqual(yield* status(), "todo");
        assert.strictEqual(markdown.count("setStatus"), 0);
        assert.strictEqual((yield* snapshot())?.autoStarted, false);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("never moves a done item back", () => {
      const { harness, run } = launching({
        prepare: (work, ref) => work.setStatus(owner, { ref, status: "done" }),
      });
      return Effect.gen(function* () {
        const { status, snapshot } = yield* run;
        assert.strictEqual(yield* status(), "done");
        assert.strictEqual((yield* snapshot())?.autoStarted, false);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("leaves an item finished during the launch done", () => {
      const { harness, run } = launching({
        during: (work, ref) => work.setStatus(owner, { ref, status: "done" }),
      });
      return Effect.gen(function* () {
        const { status, snapshot } = yield* run;
        assert.strictEqual(yield* status(), "done");
        assert.strictEqual((yield* snapshot())?.autoStarted, false);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("writes the status only on the thread's first launch", () => {
      const { markdown, harness, run } = launching({});
      return Effect.gen(function* () {
        const { work, ref, launch, status } = yield* run;
        assert.strictEqual(markdown.count("setStatus"), 1);
        // Someone moved it back; a relaunch of the same thread leaves that alone.
        yield* work.setStatus(owner, { ref, status: "todo" });
        yield* work.getItem(reader, { ref });
        yield* launch();
        assert.strictEqual(markdown.count("setStatus"), 2);
        assert.strictEqual(yield* status(), "todo");
      }).pipe(Effect.provide(harness.layer));
    });

    describe("undoing the start once its delivery is cancelled", () => {
      it.effect("moves an item the thread auto-started back to todo", () => {
        const { markdown, harness, run } = launching({});
        return Effect.gen(function* () {
          const { work, ref, status } = yield* run;
          assert.strictEqual(yield* work.undoAutoStart({ ref, threadIds: [thread] }), true);
          assert.strictEqual(yield* status(), "todo");
          assert.strictEqual(markdown.count("setStatus"), 2);
        }).pipe(Effect.provide(harness.layer));
      });

      it.effect("writes against the item read now, not the revision the link recorded", () => {
        const { harness, run } = launching({});
        return Effect.gen(function* () {
          const { work, ref, status, snapshot } = yield* run;
          const current = yield* work.getItem(reader, { ref });
          yield* work.updateItem(owner, {
            ref,
            body: "Ship it, with notes.",
            expectedRevision: current.revision,
          });
          const moved = yield* work.getItem(reader, { ref });
          assert.notStrictEqual(moved.revision, (yield* snapshot())?.revision);
          assert.strictEqual(yield* work.undoAutoStart({ ref, threadIds: [thread] }), true);
          assert.strictEqual(yield* status(), "todo");
        }).pipe(Effect.provide(harness.layer));
      });

      it.effect("leaves an item the owner set in progress alone", () => {
        const { markdown, harness, run } = launching({ autoStart: false });
        return Effect.gen(function* () {
          const { work, ref, status } = yield* run;
          yield* work.setStatus(owner, { ref, status: "in_progress" });
          assert.strictEqual(markdown.count("setStatus"), 1);
          assert.strictEqual(yield* work.undoAutoStart({ ref, threadIds: [thread] }), false);
          assert.strictEqual(yield* status(), "in_progress");
          assert.strictEqual(markdown.count("setStatus"), 1);
        }).pipe(Effect.provide(harness.layer));
      });

      it.effect("leaves an item set done since done", () => {
        const { harness, run } = launching({});
        return Effect.gen(function* () {
          const { work, ref, status } = yield* run;
          yield* work.setStatus(owner, { ref, status: "done" });
          assert.strictEqual(yield* work.undoAutoStart({ ref, threadIds: [thread] }), false);
          assert.strictEqual(yield* status(), "done");
        }).pipe(Effect.provide(harness.layer));
      });

      it.effect("leaves an item another thread auto-started in progress", () => {
        const { harness, run } = launching({});
        return Effect.gen(function* () {
          const { work, ref, status } = yield* run;
          const other = ThreadId.make("thread-other");
          assert.strictEqual(yield* work.undoAutoStart({ ref, threadIds: [other] }), false);
          assert.strictEqual(yield* status(), "in_progress");
        }).pipe(Effect.provide(harness.layer));
      });

      it.effect("leaves an item a thread linked since works on in progress", () => {
        const { harness, run } = launching({});
        return Effect.gen(function* () {
          const { work, ref, status } = yield* run;
          const other = ThreadId.make("thread-again");
          yield* TestClock.adjust("1 minute");
          yield* work.linkLaunch(
            { ref, threadId: other, origin: "factory" },
            Effect.sync(() => harness.threads.set(other, threadShell(other, alpha))),
          );
          assert.strictEqual(yield* work.undoAutoStart({ ref, threadIds: [thread] }), false);
          assert.strictEqual(yield* status(), "in_progress");
        }).pipe(Effect.provide(harness.layer));
      });

      it.effect(
        "withdraws a start still launching: the item stays todo, never auto-started",
        () => {
          const { markdown, harness, run } = launching({
            during: (work, ref) =>
              work
                .undoAutoStart({ ref, threadIds: [thread] })
                .pipe(Effect.tap((undone) => Effect.sync(() => assert.isFalse(undone)))),
          });
          return Effect.gen(function* () {
            const { status, snapshot } = yield* run;
            assert.strictEqual(yield* status(), "todo");
            assert.strictEqual((yield* snapshot())?.autoStarted, false);
            assert.strictEqual(markdown.count("setStatus"), 0);
          }).pipe(Effect.provide(harness.layer));
        },
      );

      it.effect("skips the start of a launch whose work was cancelled before the link", () => {
        const markdown = fakeAdapter("markdown");
        const harness = seeded(markdown.adapter);
        return Effect.gen(function* () {
          const work = yield* WorkService.WorkService;
          const source = yield* work.saveSource(owner, {
            projectId: alpha,
            label: "Tasks",
            config: { kind: "markdown", directory: "tasks", autoStart: true },
          });
          const { ref } = yield* work.createItem(owner, {
            sourceId: source.sourceId,
            title: "Ship",
          });
          yield* work.getItem(reader, { ref });
          yield* work.linkLaunch(
            { ref, threadId: thread, origin: "factory", cancelled: Effect.succeed(true) },
            Effect.sync(() => harness.threads.set(thread, threadShell(thread, alpha))),
          );
          const item = yield* work.getItem(reader, { ref });
          assert.strictEqual(item.status, "todo");
          const { links } = yield* work.listLinks(owner, { threadId: thread });
          assert.strictEqual(links[0]?.snapshot.autoStarted, false);
          assert.strictEqual(markdown.count("setStatus"), 0);
        }).pipe(Effect.provide(harness.layer));
      });

      it.effect("starts an item when an undo during its launch names other threads", () => {
        const { harness, run } = launching({
          during: (work, ref) =>
            work.undoAutoStart({ ref, threadIds: [ThreadId.make("thread-other")] }),
        });
        return Effect.gen(function* () {
          const { status, snapshot } = yield* run;
          assert.strictEqual(yield* status(), "in_progress");
          assert.strictEqual((yield* snapshot())?.autoStarted, true);
        }).pipe(Effect.provide(harness.layer));
      });

      it.effect("moves the item back when the undo comes while the start is written", () => {
        const gate = { entered: Deferred.makeUnsafe<void>(), release: Deferred.makeUnsafe<void>() };
        const created: { ref?: WorkItemRef } = {};
        const { markdown, harness, run } = launching({
          prepare: (_, ref) => Effect.sync(() => (created.ref = ref)),
          wrap: (adapter) => ({
            ...adapter,
            setStatus: (runtime, input, actor) =>
              Deferred.succeed(gate.entered, undefined).pipe(
                Effect.andThen(Deferred.await(gate.release)),
                Effect.andThen(adapter.setStatus(runtime, input, actor)),
              ),
          }),
        });
        return Effect.gen(function* () {
          const work = yield* WorkService.WorkService;
          const running = yield* Effect.forkChild(run);
          yield* Deferred.await(gate.entered);
          const ref = created.ref!;
          // The link is not auto-started yet, so this undo alone moves nothing.
          assert.strictEqual(yield* work.undoAutoStart({ ref, threadIds: [thread] }), false);
          yield* Deferred.succeed(gate.release, undefined);
          const { status } = yield* Fiber.join(running);
          assert.strictEqual(yield* status(), "todo");
          assert.strictEqual(markdown.count("setStatus"), 2);
        }).pipe(Effect.provide(harness.layer));
      });

      it.effect("returns false without failing when the source fails", () => {
        const { markdown, harness, run } = launching({});
        return Effect.gen(function* () {
          const { work, ref, status } = yield* run;
          markdown.fail = new WorkRateLimited({});
          assert.strictEqual(yield* work.undoAutoStart({ ref, threadIds: [thread] }), false);
          markdown.fail = null;
          assert.strictEqual(yield* status(), "in_progress");
        }).pipe(Effect.provide(harness.layer));
      });
    });
  });

  describe("a link's scope baseline", () => {
    const thread = ThreadId.make("thread-linked");
    const notes = "## Notes\n\n- 2026-10-20T10:40:00Z (bot) Verify passed.\n";

    /** The item's one link and whether it reads as changed, with the revision moved or not. */
    const reading = (ref: WorkItemRef) =>
      Effect.flatMap(WorkService.WorkService, (work) =>
        work.getItem(owner, { ref }).pipe(
          Effect.map((detail) => ({
            changed: workItemScopeChanged(detail.links[0]!, detail),
            revisionMoved: detail.links[0]!.snapshot.revision !== detail.revision,
            detail,
          })),
        ),
      );

    it.effect(
      "moves for a title or body edit, and for no comment, Notes, status or assignee",
      () => {
        const markdown = fakeAdapter("markdown");
        const harness = seeded(markdown.adapter);
        harness.threads.set(thread, threadShell(thread, alpha));
        return Effect.gen(function* () {
          const work = yield* WorkService.WorkService;
          const source = yield* work.saveSource(owner, {
            projectId: alpha,
            label: "Tasks",
            config: markdownConfig("tasks"),
          });
          const item = yield* work.createItem(owner, {
            sourceId: source.sourceId,
            title: "Ship it",
            body: "Export CSV.\n",
          });
          const read = () => reading(item.ref);
          yield* work.setLink(owner, { ref: item.ref, threadId: thread, action: "link" });
          const linked = yield* read();
          assert.isFalse(linked.changed);
          assert.isFalse(linked.revisionMoved);
          assert.strictEqual(
            linked.detail.links[0]?.snapshot.scopeFingerprint,
            linked.detail.scopeFingerprint,
          );

          yield* work.addComment(owner, { ref: item.ref, body: "Progress." });
          assert.isFalse((yield* read()).changed);

          yield* work.setStatus(owner, { ref: item.ref, status: "in_progress" });
          const started = yield* read();
          assert.isFalse(started.changed);
          assert.isTrue(started.revisionMoved);

          yield* work.updateItem(owner, { ref: item.ref, assignee: "someone" });
          assert.isFalse((yield* read()).changed);

          // A Markdown comment lands in the body's Notes, which moves the revision and no scope.
          yield* work.updateItem(owner, {
            ref: item.ref,
            expectedRevision: (yield* read()).detail.revision,
            body: `Export CSV.\n\n${notes}`,
          });
          assert.isFalse((yield* read()).changed);

          yield* work.updateItem(owner, {
            ref: item.ref,
            expectedRevision: (yield* read()).detail.revision,
            body: `Export CSV and PDF.\n\n${notes}`,
          });
          assert.isTrue((yield* read()).changed);

          yield* work.updateItem(owner, {
            ref: item.ref,
            expectedRevision: (yield* read()).detail.revision,
            body: `Export CSV.\n\n${notes}`,
          });
          assert.isFalse((yield* read()).changed);

          yield* work.updateItem(owner, {
            ref: item.ref,
            expectedRevision: (yield* read()).detail.revision,
            title: "Ship it soon",
          });
          assert.isTrue((yield* read()).changed);
        }).pipe(Effect.provide(harness.layer));
      },
    );

    it.effect("never claims a change for a link stored without one", () => {
      const markdown = fakeAdapter("markdown");
      const harness = seeded(markdown.adapter);
      return Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const store = yield* WorkLinkStore.WorkLinkStore;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship it" });
        yield* store.link({
          ...item.ref,
          threadId: thread,
          source: "started",
          snapshot: {
            key: item.key,
            title: item.title,
            status: item.status,
            url: item.url,
            revision: "an older revision",
            autoStarted: false,
          },
        });
        yield* work.updateItem(owner, {
          ref: item.ref,
          expectedRevision: item.revision,
          title: "Ship it soon",
        });
        const { changed, revisionMoved } = yield* reading(item.ref);
        assert.isTrue(revisionMoved);
        assert.isFalse(changed);
      }).pipe(Effect.provide(harness.layer));
    });

    it.effect("is written by a launch's link, from the read the launch renders", () => {
      const markdown = fakeAdapter("markdown");
      const harness = seeded(markdown.adapter);
      return Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship it" });
        const { scopeFingerprint } = yield* work.getItem(owner, { ref: item.ref });
        yield* work.linkLaunch(
          { ref: item.ref, threadId: thread, origin: "factory" },
          Effect.sync(() => harness.threads.set(thread, threadShell(thread, alpha))),
        );
        const { links } = yield* work.listLinks(owner, { threadId: thread });
        assert.strictEqual(links[0]?.snapshot.scopeFingerprint, scopeFingerprint);
        assert.isDefined(scopeFingerprint);
      }).pipe(Effect.provide(harness.layer));
    });
  });

  describe("currentSummaries", () => {
    it.effect("asks a source once per interval and again after a write, writing nothing", () => {
      const markdown = fakeAdapter("markdown");
      const harness = seeded(markdown.adapter);
      return Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const one = yield* work.createItem(owner, { sourceId: source.sourceId, title: "One" });
        const two = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Two" });
        const ids = [one.ref.itemId, two.ref.itemId];
        const titles = (summaries: ReadonlyArray<{ readonly title: string }>) =>
          summaries.map(({ title }) => title);

        assert.deepStrictEqual(titles(yield* work.currentSummaries(source.sourceId, ids)), [
          "One",
          "Two",
        ]);
        // However a caller orders them, the same items are the same read.
        yield* work.currentSummaries(source.sourceId, ids.toReversed());
        assert.strictEqual(markdown.count("snapshots"), 1);

        yield* TestClock.adjust("16 seconds");
        yield* work.currentSummaries(source.sourceId, ids);
        assert.strictEqual(markdown.count("snapshots"), 2);

        yield* work.updateItem(owner, {
          ref: one.ref,
          expectedRevision: one.revision,
          title: "One, renamed",
        });
        assert.deepStrictEqual(titles(yield* work.currentSummaries(source.sourceId, ids)), [
          "One, renamed",
          "Two",
        ]);
        assert.strictEqual(markdown.count("snapshots"), 3);
        // The two creates and the one rename above are all the writes there were.
        assert.strictEqual(markdown.count("create"), 2);
        assert.strictEqual(markdown.count("update"), 1);
        assert.strictEqual(markdown.count("setStatus"), 0);
        assert.strictEqual(markdown.count("comment"), 0);
      }).pipe(Effect.provide(harness.layer));
    });
  });
});
