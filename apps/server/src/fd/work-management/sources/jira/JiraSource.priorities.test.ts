import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { owner } from "../../testkit/fakes.ts";
import type { WorkSourceRuntime } from "../WorkSourceAdapter.ts";
import * as JiraSource from "./JiraSource.ts";

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const runtime: WorkSourceRuntime = {
  sourceId,
  projectId: ProjectId.make("p"),
  kind: "jira",
  identity: "acme.atlassian.net/PROJ",
  config: {
    kind: "jira",
    siteUrl: "https://acme.atlassian.net",
    projectKey: "PROJ",
    email: "me@acme.test",
  },
  rootPath: "/repo",
  secret: "token",
  interactive: true,
};

// The owner's scheme, in the order its own picker lists it.
const scheme = [
  { id: "1", name: "Critical" },
  { id: "2", name: "Blocker" },
  { id: "3", name: "Major" },
  { id: "4", name: "Normal" },
  { id: "5", name: "High" },
  { id: "6", name: "Minor" },
  { id: "7", name: "Trivial" },
];

const issueJson = (key: string, priority: { id: string; name: string } | null) => ({
  id: `100${key.slice(5)}`,
  key,
  fields: {
    summary: `Issue ${key}`,
    status: { id: "1", name: "To Do", statusCategory: { key: "new" } },
    priority,
    updated: "2026-12-10T10:00:00.000+0000",
    labels: [],
    issuelinks: [],
  },
});

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly search: URLSearchParams;
  readonly body: unknown;
}

const decoder = new TextDecoder();

const fakeJira = (answer: (seen: Seen) => unknown) => {
  const seen: Array<Seen> = [];
  const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      const entry: Seen = {
        method: request.method,
        path: url.pathname,
        search: new URLSearchParams(
          [...request.urlParams].map(([name, value]): [string, string] => [name, String(value)]),
        ),
        body:
          request.body._tag === "Uint8Array"
            ? (JSON.parse(decoder.decode(request.body.body)) as unknown)
            : undefined,
      };
      seen.push(entry);
      const body = answer(entry);
      return HttpClientResponse.fromWeb(
        request,
        new Response(body === undefined ? null : JSON.stringify(body), {
          status: body === undefined ? 204 : 200,
        }),
      );
    }),
  );
  return {
    seen,
    layer: Layer.merge(Layer.succeed(HttpClient.HttpClient, client), SourceControlRateLimit.layer),
  };
};

const adapterWith = (fake: ReturnType<typeof fakeJira>) =>
  JiraSource.make({ readRetries: 0, issueWriteSpacingMs: 0 }).pipe(Effect.provide(fake.layer));

const named = (name: string) => scheme.find((priority) => priority.name === name)!;

describe("JiraSource priorities", () => {
  it.effect("reads each issue's own priority and the Work level it sorts as", () =>
    Effect.gen(function* () {
      const issues = [
        issueJson("PROJ-1", named("Normal")),
        issueJson("PROJ-2", named("Blocker")),
        issueJson("PROJ-3", named("Critical")),
        issueJson("PROJ-4", named("Minor")),
        issueJson("PROJ-5", named("Trivial")),
        issueJson("PROJ-6", null),
      ];
      const adapter = yield* adapterWith(
        fakeJira((seen) =>
          seen.path === "/rest/api/3/search/jql" ? { issues } : issueJson("PROJ-1", null),
        ),
      );
      const listed = yield* adapter.list(runtime, { sourceId, limit: 20 });
      assert.deepStrictEqual(
        listed.items.map((item) => [item.key, item.nativePriority?.name ?? null, item.priority]),
        [
          ["PROJ-1", "Normal", "medium"],
          ["PROJ-2", "Blocker", "high"],
          ["PROJ-3", "Critical", "high"],
          ["PROJ-4", "Minor", "low"],
          ["PROJ-5", "Trivial", "low"],
          ["PROJ-6", null, null],
        ],
      );
      assert.deepStrictEqual(listed.items[0]?.nativePriority, { id: "4", name: "Normal" });
    }),
  );

  it.effect("lists the project's scheme in its own order, each with its level", () =>
    Effect.gen(function* () {
      const fake = fakeJira((seen) => {
        if (seen.path === "/rest/api/3/project/PROJ") return { id: "10000", key: "PROJ" };
        if (seen.path === "/rest/api/3/priority/search") {
          return { values: [...scheme, { id: "8", name: "Someday" }] };
        }
        return undefined;
      });
      const adapter = yield* adapterWith(fake);
      const priorities = yield* adapter.priorities!(runtime);
      assert.deepStrictEqual(
        priorities.map((priority) => [priority.name, priority.level]),
        [
          ["Critical", "high"],
          ["Blocker", "high"],
          ["Major", "high"],
          ["Normal", "medium"],
          ["High", "high"],
          ["Minor", "low"],
          ["Trivial", "low"],
          // A name Work does not know takes its place in the scheme: the last third reads as low.
          ["Someday", "low"],
        ],
      );
      const read = fake.seen.find((seen) => seen.path === "/rest/api/3/priority/search");
      assert.strictEqual(read?.search.get("projectId"), "10000");
    }),
  );

  it.effect("writes the priority it is set to, by the scheme's id", () =>
    Effect.gen(function* () {
      const fake = fakeJira((seen) => {
        if (seen.method === "PUT") return undefined;
        if (seen.path.endsWith("/issuetypes")) return { issueTypes: [{ id: "3", name: "Task" }] };
        if (seen.method === "POST") return { id: "10009", key: "PROJ-9" };
        return issueJson("PROJ-7", named("Major"));
      });
      const adapter = yield* adapterWith(fake);
      const updated = yield* adapter.update(
        runtime,
        { ref: { sourceId, itemId: WorkItemId.make("PROJ-7") }, nativePriority: "3" },
        owner,
      );
      const put = fake.seen.find((seen) => seen.method === "PUT");
      assert.deepStrictEqual((put!.body as { fields: Record<string, unknown> }).fields, {
        priority: { id: "3" },
      });
      assert.deepStrictEqual(updated.nativePriority, { id: "3", name: "Major" });

      yield* adapter.create(runtime, { sourceId, title: "New", nativePriority: "2" }, owner);
      const post = fake.seen.find(
        (seen) => seen.method === "POST" && seen.path === "/rest/api/3/issue",
      );
      assert.deepStrictEqual((post!.body as { fields: Record<string, unknown> }).fields.priority, {
        id: "2",
      });
    }),
  );
});
