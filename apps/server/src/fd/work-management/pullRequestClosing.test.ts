import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { PullRequestLines, withPullRequestLines } from "../pull-request-lines/index.ts";
import { layerPersistence, layerPullRequestLines } from "./index.ts";
import * as WorkLinkStore from "./persistence/WorkLinkStore.ts";
import * as WorkSourceStore from "./persistence/WorkSourceStore.ts";

const sentryId = WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");
const tasksId = WorkSourceId.make("0b1c2d3e-4f50-4617-8899-aabbccddeeff");
const projectId = ProjectId.make("project-alpha");

const snapshot = (key: string) => ({
  key,
  title: `Item ${key}`,
  status: "todo" as const,
  url: null,
  revision: "r1",
  autoStarted: false,
});

describe("Work's pull request lines", () => {
  it.effect("names the Sentry issues a thread was started on, and no other item", () =>
    Effect.gen(function* () {
      const sources = yield* WorkSourceStore.WorkSourceStore;
      const links = yield* WorkLinkStore.WorkLinkStore;
      yield* sources.insertOrRevive({
        sourceId: sentryId,
        projectId,
        kind: "sentry",
        identity: "sentry.io/acme/web",
        label: "Errors",
        config: {
          kind: "sentry",
          baseUrl: "https://sentry.io",
          organization: "acme",
          projects: ["web"],
          query: "is:unresolved",
        },
        secretName: null,
      });
      yield* sources.insertOrRevive({
        sourceId: tasksId,
        projectId,
        kind: "markdown",
        identity: "tasks",
        label: "Tasks",
        config: { kind: "markdown", directory: "tasks", autoStart: true },
        secretName: null,
      });
      const link = (
        sourceId: WorkSourceId,
        key: string,
        thread: string,
        source: "started" | "manual",
      ) =>
        links.link({
          sourceId,
          itemId: WorkItemId.make(key),
          threadId: ThreadId.make(thread),
          source,
          snapshot: snapshot(key),
        });
      yield* link(sentryId, "WEB-1A2", "started-on-sentry", "started");
      yield* link(tasksId, "fd-aaaaaa", "started-on-sentry", "started");
      yield* link(sentryId, "WEB-1A3", "started-on-sentry", "manual");
      yield* link(tasksId, "fd-bbbbbb", "started-on-task", "started");

      const lines = yield* PullRequestLines;
      assert.deepStrictEqual(yield* lines(ThreadId.make("started-on-sentry")), ["Fixes WEB-1A2"]);
      assert.deepStrictEqual(yield* lines(ThreadId.make("started-on-task")), []);
      assert.deepStrictEqual(yield* lines(ThreadId.make("unlinked")), []);
    }).pipe(
      Effect.provide(
        layerPullRequestLines.pipe(
          Layer.provideMerge(layerPersistence),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
  );

  it("adds a line once, after the description, and leaves a description that has it alone", () => {
    assert.strictEqual(
      withPullRequestLines("Summary.\n", ["Fixes WEB-1A2"]),
      "Summary.\n\nFixes WEB-1A2\n",
    );
    const carried = "Summary.\n\nFixes WEB-1A2\n\nTesting: ran it.";
    assert.strictEqual(withPullRequestLines(carried, ["Fixes WEB-1A2"]), carried);
    assert.strictEqual(withPullRequestLines("Summary.", []), "Summary.");
  });
});
