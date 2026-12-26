import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const issueJson = (key: string) => ({
  id: "10001",
  key,
  fields: {
    summary: "Fix login",
    status: { id: "1", name: "To Do", statusCategory: { key: "new" } },
    updated: "2026-12-10T10:00:00.000+0000",
    labels: [],
    fixVersions: [
      { id: "201", name: "1.4", released: false },
      { id: "202", name: "1.5", released: false },
    ],
    issuelinks: [],
  },
});

const projectVersions = [
  { id: "200", name: "1.3", released: true, archived: false, releaseDate: "2026-11-01" },
  { id: "201", name: "1.4", released: false, archived: false },
  { id: "202", name: "1.5", released: false, archived: false },
  { id: "199", name: "0.9", released: true, archived: true },
];

const decoder = new TextDecoder();

const fakeJira = (answer: (seen: Seen) => unknown) => {
  const seen: Array<Seen> = [];
  const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
    Effect.sync(() => {
      const entry: Seen = {
        method: request.method,
        path: new URL(request.url).pathname,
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
  const layer = Layer.merge(
    Layer.succeed(HttpClient.HttpClient, client),
    SourceControlRateLimit.layer,
  );
  return { seen, layer };
};

const jira = () =>
  fakeJira((seen) => {
    if (seen.path === "/rest/api/3/search/jql") return { issues: [issueJson("PROJ-7")] };
    if (seen.path.endsWith("/comment")) return { comments: [] };
    if (seen.path === "/rest/api/3/project/PROJ/versions") return projectVersions;
    if (seen.path === "/rest/api/3/project/PROJ") return { id: "10000", key: "PROJ" };
    if (seen.path === "/rest/api/3/version") {
      return {
        id: "300",
        name: "2.0",
        released: false,
        archived: false,
        releaseDate: "2027-01-15",
      };
    }
    if (seen.path === "/rest/api/3/version/201/unresolvedIssueCount") {
      return { self: "x", issuesCount: 7, issuesUnresolvedCount: 2 };
    }
    if (seen.method === "PUT" && seen.path.startsWith("/rest/api/3/version/")) {
      return { id: "201", name: "1.4", released: true, archived: false, releaseDate: "2026-12-10" };
    }
    if (seen.method === "PUT") return undefined;
    return issueJson("PROJ-7");
  });

const adapterWith = (fake: ReturnType<typeof fakeJira>) =>
  JiraSource.make({ readRetries: 0, issueWriteSpacingMs: 0 }).pipe(Effect.provide(fake.layer));

const updates = (fake: ReturnType<typeof fakeJira>) =>
  fake.seen.filter((seen) => seen.method === "PUT").map((seen) => seen.body);

describe("JiraSource fix versions", () => {
  it.effect("names them among the fields a Jira item writes", () =>
    Effect.gen(function* () {
      const adapter = yield* adapterWith(jira());
      assert.include(adapter.capabilities.fields, "fixVersions");
    }),
  );

  it.effect("reads an issue's two fix versions in a list and in its detail", () =>
    Effect.gen(function* () {
      const fake = jira();
      const adapter = yield* adapterWith(fake);
      const listed = yield* adapter.list(runtime, { sourceId, limit: 20 });
      assert.deepStrictEqual(listed.items[0]?.fixVersions, ["1.4", "1.5"]);
      const search = fake.seen.find((seen) => seen.path === "/rest/api/3/search/jql");
      const fields = (search?.body as { fields?: ReadonlyArray<string> } | undefined)?.fields;
      assert.include(fields ?? [], "fixVersions");
      const detail = yield* adapter.get(runtime, WorkItemId.make("PROJ-7"));
      assert.deepStrictEqual(detail.fixVersions, ["1.4", "1.5"]);
    }),
  );

  it.effect("sends only the version added and the version removed", () =>
    Effect.gen(function* () {
      const fake = jira();
      const adapter = yield* adapterWith(fake);
      const ref = { sourceId, itemId: WorkItemId.make("PROJ-7") };
      yield* adapter.update(runtime, { ref, fixVersions: { add: ["1.3"], remove: [] } }, owner);
      yield* adapter.update(runtime, { ref, fixVersions: { add: [], remove: ["1.4"] } }, owner);
      assert.deepStrictEqual(updates(fake), [
        { update: { fixVersions: [{ add: { name: "1.3" } }] } },
        { update: { fixVersions: [{ remove: { name: "1.4" } }] } },
      ]);
    }),
  );

  it.effect("writes a name as the project spells it", () =>
    Effect.gen(function* () {
      const fake = jira();
      const adapter = yield* adapterWith(fake);
      const ref = { sourceId, itemId: WorkItemId.make("PROJ-7") };
      yield* adapter.update(runtime, { ref, fixVersions: { add: [" 1.3 "], remove: [] } }, owner);
      assert.deepStrictEqual(updates(fake), [
        { update: { fixVersions: [{ add: { name: "1.3" } }] } },
      ]);
    }),
  );

  it.effect(
    "refuses a name the project does not have, naming the ones it has, and writes nothing",
    () =>
      Effect.gen(function* () {
        const fake = jira();
        const adapter = yield* adapterWith(fake);
        const ref = { sourceId, itemId: WorkItemId.make("PROJ-7") };
        const exit = yield* Effect.exit(
          adapter.update(runtime, { ref, fixVersions: { add: ["9.9"], remove: [] } }, owner),
        );
        assert.isTrue(Exit.isFailure(exit));
        const error = Exit.isFailure(exit) ? JSON.stringify(exit.cause) : "";
        assert.include(error, "WorkInvalid");
        assert.include(error, "no version named 9.9. Its versions: 1.3, 1.4, 1.5.");
        assert.deepStrictEqual(updates(fake), []);
      }),
  );

  it.effect("lists the project's versions with their dates and states", () =>
    Effect.gen(function* () {
      const adapter = yield* adapterWith(jira());
      const versions = yield* adapter.versions!(runtime);
      assert.deepStrictEqual(versions[0], {
        id: "200",
        name: "1.3",
        releaseDate: "2026-11-01",
        released: true,
        archived: false,
      });
      assert.deepStrictEqual(versions[1], {
        id: "201",
        name: "1.4",
        releaseDate: null,
        released: false,
        archived: false,
      });
      assert.isTrue(versions[3]?.archived);
    }),
  );

  it.effect("creates a version in the source's project", () =>
    Effect.gen(function* () {
      const fake = jira();
      const adapter = yield* adapterWith(fake);
      const created = yield* adapter.createVersion!(runtime, {
        name: " 2.0 ",
        releaseDate: "2027-01-15",
      });
      assert.strictEqual(created.name, "2.0");
      const post = fake.seen.find((seen) => seen.path === "/rest/api/3/version");
      assert.strictEqual(post?.method, "POST");
      assert.deepStrictEqual(post?.body, {
        name: "2.0",
        projectId: 10000,
        releaseDate: "2027-01-15",
      });
    }),
  );

  it.effect("asks Jira's search for the items of a fix version, and names the filter", () =>
    Effect.gen(function* () {
      const fake = jira();
      const adapter = yield* adapterWith(fake);
      yield* adapter.list(runtime, { sourceId, limit: 20, fixVersions: ["1.4", 'Big "one"'] });
      const search = fake.seen.find((seen) => seen.path === "/rest/api/3/search/jql");
      const jql = (search?.body as { jql?: string } | undefined)?.jql ?? "";
      assert.include(jql, 'fixVersion in ("1.4", "Big \\"one\\"")');
      assert.include(adapter.capabilities.filters ?? [], "version");
    }),
  );

  it.effect("releases a version, moving its unresolved issues by the other version's URL", () =>
    Effect.gen(function* () {
      const fake = jira();
      const adapter = yield* adapterWith(fake);
      const released = yield* adapter.updateVersion!(runtime, "201", {
        released: true,
        releaseDate: "2026-12-10",
        moveOpenTo: "202",
      });
      assert.isTrue(released.released);
      yield* adapter.updateVersion!(runtime, "201", { released: false });
      yield* adapter.updateVersion!(runtime, "201", { name: " 1.4.1 ", releaseDate: null });
      const puts = fake.seen.filter((seen) => seen.method === "PUT");
      assert.deepStrictEqual(
        puts.map((seen) => [seen.path, seen.body]),
        [
          [
            "/rest/api/3/version/201",
            {
              releaseDate: "2026-12-10",
              released: true,
              moveUnfixedIssuesTo: "https://acme.atlassian.net/rest/api/3/version/202",
            },
          ],
          ["/rest/api/3/version/201", { released: false }],
          ["/rest/api/3/version/201", { name: "1.4.1", releaseDate: null }],
        ],
      );
    }),
  );

  describe("version progress", () => {
    interface Issue {
      readonly labels: ReadonlyArray<string>;
      readonly category: "new" | "indeterminate" | "done";
      readonly resolved: boolean;
    }
    const categoryIds = { new: 2, done: 3, indeterminate: 4 } as const;
    // Counts searches the way Jira would for one version's issues, and still answers Jira's own
    // version counts, which follow the Resolution field and know nothing of labels.
    const versionJira = (issues: ReadonlyArray<Issue>) =>
      fakeJira((seen) => {
        if (seen.path === "/rest/api/3/version/201/unresolvedIssueCount") {
          return {
            issuesCount: issues.length,
            issuesUnresolvedCount: issues.filter((issue) => !issue.resolved).length,
          };
        }
        if (seen.path !== "/rest/api/3/search/approximate-count") return undefined;
        const jql = (seen.body as { jql: string }).jql;
        if (!jql.includes(`project = "PROJ"`) || !jql.includes("fixVersion = 201")) {
          return { count: 0 };
        }
        const label = /labels = "([^"]+)"/.exec(jql)?.[1];
        const category = /statusCategory = (\d+)/.exec(jql)?.[1];
        return {
          count: issues.filter(
            (issue) =>
              (label === undefined || issue.labels.includes(label)) &&
              (category === undefined || String(categoryIds[issue.category]) === category),
          ).length,
        };
      });

    it.effect("counts issues in a done status as done even with no resolution", () =>
      Effect.gen(function* () {
        const done: Issue = { labels: [], category: "done", resolved: false };
        const adapter = yield* adapterWith(versionJira([done, done, done]));
        assert.deepStrictEqual(yield* adapter.versionProgress!(runtime, "201"), {
          total: 3,
          open: 0,
        });
      }),
    );

    it.effect("counts an open issue by its status category even when it is resolved", () =>
      Effect.gen(function* () {
        const adapter = yield* adapterWith(
          versionJira([
            { labels: [], category: "done", resolved: true },
            { labels: [], category: "indeterminate", resolved: true },
            { labels: [], category: "new", resolved: false },
          ]),
        );
        assert.deepStrictEqual(yield* adapter.versionProgress!(runtime, "201"), {
          total: 3,
          open: 2,
        });
      }),
    );

    it.effect("counts only the issues carrying the source's label", () =>
      Effect.gen(function* () {
        const fake = versionJira([
          { labels: ["web"], category: "done", resolved: true },
          { labels: ["web"], category: "new", resolved: false },
          { labels: ["mobile"], category: "done", resolved: true },
          { labels: [], category: "new", resolved: false },
        ]);
        const adapter = yield* adapterWith(fake);
        const labelled: WorkSourceRuntime = {
          ...runtime,
          config: {
            kind: "jira",
            siteUrl: "https://acme.atlassian.net",
            projectKey: "PROJ",
            email: "me@acme.test",
            label: "web",
          },
        };
        assert.deepStrictEqual(yield* adapter.versionProgress!(labelled, "201"), {
          total: 2,
          open: 1,
        });
      }),
    );

    it.effect("refuses a version id that is not one of Jira's", () =>
      Effect.gen(function* () {
        const fake = versionJira([]);
        const adapter = yield* adapterWith(fake);
        const exit = yield* Effect.exit(adapter.versionProgress!(runtime, "1 OR project = X"));
        assert.isTrue(Exit.isFailure(exit));
        assert.deepStrictEqual(fake.seen, []);
      }),
    );
  });
});
