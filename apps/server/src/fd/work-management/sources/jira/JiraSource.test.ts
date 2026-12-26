import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  WorkSourceId,
  workListQueryFilters,
} from "@t3tools/contracts/fd/work-management";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import type { WorkDomainError } from "../../errors.ts";
import { workItemContentFingerprint } from "../../model/scope.ts";
import { owner } from "../../testkit/fakes.ts";
import type { WorkSourceRuntime } from "../WorkSourceAdapter.ts";
import { SCOPED_TOKEN_MESSAGE } from "./JiraApi.ts";
import * as JiraSource from "./JiraSource.ts";

const TOKEN = "super-secret-token";
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const runtime = (overrides: Partial<WorkSourceRuntime> = {}): WorkSourceRuntime => ({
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
  secret: TOKEN,
  interactive: false,
  ...overrides,
});

interface Answer {
  readonly status?: number;
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
}

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly authorization: string | undefined;
  /** When the request was sent, on the test clock. */
  readonly at: number;
}

const issueJson = (key: string, overrides: Record<string, unknown> = {}) => ({
  id: "10001",
  key,
  fields: {
    summary: "Fix login",
    status: { id: "3", name: "In Review", statusCategory: { key: "indeterminate" } },
    resolution: null,
    assignee: { accountId: "acc-1", displayName: "Ann" },
    priority: { name: "Highest" },
    parent: null,
    updated: "2026-10-20T10:00:00.000+0000",
    created: "2026-10-01T08:00:00.000+0200",
    labels: ["auth"],
    issuelinks: [],
    description: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Steps" }] }],
    },
    ...overrides,
  },
});

const decoder = new TextDecoder();

/** A fake Jira: answers come from a handler that sees each request. */
const fakeJira = (answer: (seen: Seen) => Answer) => {
  const seen: Array<Seen> = [];
  const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
    Effect.gen(function* () {
      const url = new URL(request.url);
      const entry: Seen = {
        at: yield* Clock.currentTimeMillis,
        method: request.method,
        path: url.pathname,
        query: Object.fromEntries(
          [...request.urlParams].map(([name, value]) => [name, String(value)]),
        ),
        body:
          request.body._tag === "Uint8Array"
            ? (JSON.parse(decoder.decode(request.body.body)) as unknown)
            : undefined,
        authorization: request.headers.authorization,
      };
      seen.push(entry);
      const result = answer(entry);
      return HttpClientResponse.fromWeb(
        request,
        new Response(result.body === undefined ? null : JSON.stringify(result.body), {
          status: result.status ?? 200,
          headers: result.headers ?? {},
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

const adapterWith = (
  fake: ReturnType<typeof fakeJira>,
  options: JiraSource.JiraSourceOptions = { readRetries: 0, issueWriteSpacingMs: 0 },
) => JiraSource.make(options).pipe(Effect.provide(fake.layer));

/**
 * Moves the test clock a second at a time, so a fiber that only starts sleeping after an earlier
 * one wakes still wakes at its own deadline.
 */
const advanceSeconds = (seconds: number) =>
  Effect.forEach(Array.from({ length: seconds }), () => TestClock.adjust("1 second"), {
    discard: true,
  });

const commentCreated = { body: { id: "c1" } };
const perIssueLimit: Answer = {
  status: 429,
  headers: { "retry-after": "30", "ratelimit-reason": "jira-per-issue-on-write" },
};

describe("JiraSource", () => {
  it.effect("searches with explicit fields and maps issues", () =>
    Effect.gen(function* () {
      const fake = fakeJira(() => ({
        body: {
          issues: [
            issueJson("proj-7", {
              status: { name: "Closed", statusCategory: { key: "done" } },
              resolution: { name: "Won't Do" },
              issuelinks: [
                {
                  type: { name: "Blocks" },
                  inwardIssue: {
                    key: "PROJ-1",
                    fields: { status: { statusCategory: { key: "new" } } },
                  },
                },
                {
                  type: { name: "Blocks" },
                  inwardIssue: {
                    key: "PROJ-2",
                    fields: { status: { statusCategory: { key: "done" } } },
                  },
                },
              ],
            }),
          ],
          nextPageToken: "T2",
        },
      }));
      const adapter = yield* adapterWith(fake);
      const result = yield* adapter.list(runtime(), {
        sourceId,
        limit: 20,
        statuses: ["cancelled"],
      });
      const [item] = result.items;
      assert.strictEqual(item?.key, "PROJ-7");
      assert.strictEqual(item?.ref.itemId, "PROJ-7");
      assert.strictEqual(item?.status, "cancelled");
      assert.strictEqual(item?.priority, "high");
      assert.deepStrictEqual([...(item?.blockedBy ?? [])], ["PROJ-1"]);
      assert.isTrue(item?.blocked);
      assert.strictEqual(item?.url, "https://acme.atlassian.net/browse/PROJ-7");
      assert.strictEqual(item?.updatedAt, "2026-10-20T10:00:00.000Z");
      assert.strictEqual(item?.createdAt, "2026-10-01T06:00:00.000Z");
      assert.strictEqual(result.nextCursor, "T2");
      const [request] = fake.seen;
      assert.strictEqual(request?.path, "/rest/api/3/search/jql");
      assert.deepInclude(request?.body as object, { maxResults: 20 });
      assert.include((request!.body as { jql: string }).jql, "statusCategory in (3)");
      assert.isTrue(request?.authorization?.startsWith("Basic "));
    }),
  );

  it.effect("stops paging when Jira hands back the same token", () =>
    Effect.gen(function* () {
      const fake = fakeJira(() => ({ body: { issues: [], nextPageToken: "SAME" } }));
      const adapter = yield* adapterWith(fake);
      const result = yield* adapter.list(runtime(), { sourceId, limit: 50, cursor: "SAME" });
      assert.isNull(result.nextCursor);
    }),
  );

  it.effect.each(["done", "cancelled"] as const)(
    "returns only normalized %s issues across mixed and empty filtered pages",
    (status) =>
      Effect.gen(function* () {
        const closed = (key: string, cancelled: boolean) =>
          issueJson(key, {
            status: { name: "Closed", statusCategory: { key: "done" } },
            resolution: cancelled ? { name: "dUpLiCaTe" } : null,
          });
        const requested = status === "cancelled";
        const fake = fakeJira(({ body }) => {
          const { nextPageToken } = body as { nextPageToken?: string };
          switch (nextPageToken) {
            case undefined:
              return {
                body: {
                  issues: [closed("PROJ-6", !requested), closed("PROJ-5", requested)],
                  nextPageToken: "T2",
                },
              };
            case "T2":
              return {
                body: {
                  issues: [closed("PROJ-4", !requested), closed("PROJ-3", !requested)],
                  nextPageToken: "T3",
                },
              };
            case "T3":
              return {
                body: {
                  issues: [closed("PROJ-2", requested), closed("PROJ-1", requested)],
                  isLast: true,
                },
              };
            default:
              throw new Error("Unexpected page token");
          }
        });
        const adapter = yield* adapterWith(fake);
        const query = {
          sourceId,
          limit: 2,
          statuses: [status],
          assignee: "me" as const,
          labels: ["auth"],
        };
        const first = yield* adapter.list(runtime(), query);
        assert.strictEqual(first.nextCursor, "T2");
        const second = yield* adapter.list(runtime(), { ...query, cursor: first.nextCursor! });
        assert.deepStrictEqual(second.items, []);
        assert.strictEqual(second.nextCursor, "T3");
        const third = yield* adapter.list(runtime(), { ...query, cursor: second.nextCursor! });
        assert.isNull(third.nextCursor);
        assert.deepStrictEqual(
          [...first.items, ...second.items, ...third.items].map((item) => [item.key, item.status]),
          [
            ["PROJ-5", status],
            ["PROJ-2", status],
            ["PROJ-1", status],
          ],
        );
        assert.strictEqual(fake.seen.length, 3);
        for (const request of fake.seen) {
          assert.deepInclude(request.body as object, { maxResults: 2 });
          const jql = (request.body as { jql: string }).jql;
          assert.include(jql, "statusCategory in (3)");
          assert.include(jql, "assignee = currentUser()");
          assert.include(jql, 'labels = "auth"');
        }
      }),
  );

  it.effect.each([
    ["a person", { assignedTo: "557058:teammate" }, 'assignee = "557058:teammate"'],
    ["unassigned items", { assignedTo: null }, "assignee is EMPTY"],
    ["issue types", { types: ["Bug", 'Big "epic"'] }, 'issuetype in ("Bug", "Big \\"epic\\"")'],
    ["native statuses", { statusNames: ["In Review"] }, 'status in ("In Review")'],
  ] as const)("sends a list narrowed to %s to Jira's search", ([, filter, clause]) =>
    Effect.gen(function* () {
      const fake = fakeJira(() => ({ body: { issues: [issueJson("PROJ-5")] } }));
      const adapter = yield* adapterWith(fake);
      const result = yield* adapter.list(runtime(), { sourceId, limit: 50, ...filter });
      assert.deepStrictEqual(
        result.items.map((item) => item.key),
        ["PROJ-5"],
      );
      const jql = (fake.seen[0]!.body as { jql: string }).jql;
      assert.include(jql, clause);
      assert.include(adapter.capabilities.filters!, workListQueryFilters(filter)[0]!);
    }),
  );

  it.effect("combines requested statuses and excludes unrelated normalized statuses", () =>
    Effect.gen(function* () {
      const fake = fakeJira(() => ({
        body: {
          issues: [
            issueJson("PROJ-5", { status: { statusCategory: { key: "new" } } }),
            issueJson("PROJ-4"),
            issueJson("PROJ-3", { status: { statusCategory: { key: "done" } } }),
            issueJson("PROJ-2", {
              status: { statusCategory: { key: "done" } },
              resolution: { name: "Cancelled" },
            }),
            issueJson("PROJ-1", { status: { statusCategory: { key: "future" } } }),
          ],
          isLast: true,
          nextPageToken: "IGNORED",
        },
      }));
      const adapter = yield* adapterWith(fake);
      const result = yield* adapter.list(runtime(), {
        sourceId,
        limit: 50,
        statuses: ["todo", "done", "cancelled"],
      });
      assert.deepStrictEqual(
        result.items.map((item) => item.status),
        ["todo", "done", "cancelled"],
      );
      assert.isNull(result.nextCursor);
      const all = yield* adapter.list(runtime(), { sourceId, limit: 50 });
      assert.strictEqual(all.items.length, 5);
      const empty = yield* adapter.list(runtime(), { sourceId, limit: 50, statuses: [] });
      assert.strictEqual(empty.items.length, 5);
    }),
  );

  it.effect("refuses a site that is not https without sending the token", () =>
    Effect.gen(function* () {
      const fake = fakeJira(() => ({ body: {} }));
      const adapter = yield* adapterWith(fake);
      const insecure = runtime({
        config: {
          kind: "jira",
          siteUrl: "http://acme.atlassian.net",
          projectKey: "PROJ",
          email: "me@acme.test",
        },
      });
      const error = yield* Effect.flip(adapter.list(insecure, { sourceId, limit: 50 }));
      assert.strictEqual(error._tag, "WorkInvalid");
      assert.strictEqual(fake.seen.length, 0);
    }),
  );

  it.effect("pauses the site on a rate limit, but not for a per-issue write limit", () =>
    Effect.gen(function* () {
      let next: Answer = { status: 429, headers: { "retry-after": "30" } };
      const fake = fakeJira(() => next);
      const adapter = yield* adapterWith(fake);
      const limited = yield* Effect.flip(adapter.list(runtime(), { sourceId, limit: 50 }));
      assert.strictEqual(limited._tag, "WorkRateLimited", limited.message);
      next = { body: { issues: [] } };
      // A background read is held back without a request while the site is paused.
      const paused = yield* Effect.flip(adapter.list(runtime(), { sourceId, limit: 50 }));
      assert.strictEqual(paused._tag, "WorkRateLimited");
      assert.strictEqual(fake.seen.length, 1);
      // The owner's own read may still go through.
      yield* adapter.list(runtime({ interactive: true }), { sourceId, limit: 50 });
      assert.strictEqual(fake.seen.length, 2);

      const perIssue = fakeJira((seen) =>
        seen.method === "POST" && seen.path.endsWith("/comment")
          ? {
              status: 429,
              headers: { "retry-after": "30", "ratelimit-reason": "jira-per-issue-on-write" },
            }
          : { body: { issues: [] } },
      );
      const other = yield* adapterWith(perIssue);
      const writeLimited = yield* Effect.flip(
        other.comment(runtime(), WorkItemId.make("PROJ-1"), "hi", owner),
      );
      assert.strictEqual(writeLimited._tag, "WorkRateLimited");
      yield* other.list(runtime(), { sourceId, limit: 50 });
      assert.strictEqual(perIssue.seen.length, 2);
    }),
  );

  it.effect("resolves a status to its unique transition and asks when several fit", () =>
    Effect.gen(function* () {
      let transitions: ReadonlyArray<unknown> = [];
      const fake = fakeJira((seen) => {
        if (seen.path.endsWith("/transitions") && seen.method === "GET") {
          return { body: { transitions } };
        }
        if (seen.path.endsWith("/transitions")) return { status: 204 };
        return { body: issueJson("PROJ-3") };
      });
      const adapter = yield* adapterWith(fake);
      const ref = { sourceId, itemId: WorkItemId.make("proj-3") };

      transitions = [
        { id: "11", name: "Resolve", to: { name: "Done", statusCategory: { key: "done" } } },
        { id: "12", name: "Close", to: { name: "Closed", statusCategory: { key: "done" } } },
      ];
      const conflict = yield* Effect.flip(
        adapter.setStatus(runtime(), { ref, status: "done" }, owner),
      );
      assert.strictEqual(conflict._tag, "WorkConflict");
      assert.deepStrictEqual(
        ((conflict as { candidates?: ReadonlyArray<{ id: string }> }).candidates ?? []).map(
          (entry) => entry.id,
        ),
        ["11", "12"],
      );

      transitions = [
        {
          id: "21",
          name: "Resolve",
          to: { name: "Done", statusCategory: { key: "done" } },
          fields: {
            resolution: {
              required: true,
              allowedValues: [
                { id: "r1", name: "Fixed" },
                { id: "r2", name: "Done" },
              ],
            },
          },
        },
      ];
      yield* adapter.setStatus(runtime(), { ref, status: "done" }, owner);
      const posted = fake.seen.find(
        (seen) => seen.method === "POST" && seen.path.endsWith("/transitions"),
      );
      assert.strictEqual(posted?.path, "/rest/api/3/issue/PROJ-3/transitions");
      assert.deepStrictEqual(posted?.body, {
        transition: { id: "21" },
        fields: { resolution: { id: "r2" } },
      });

      transitions = [
        {
          id: "31",
          name: "Reject",
          to: { name: "Rejected", statusCategory: { key: "done" } },
          fields: { customfield_1: { required: true } },
        },
      ];
      const refused = yield* Effect.flip(
        adapter.setStatus(runtime(), { ref, transitionId: "31" }, owner),
      );
      assert.strictEqual(refused._tag, "WorkUnsupported");
    }),
  );

  it.effect("sends a transition and its comment in one request", () =>
    Effect.gen(function* () {
      let transitions: ReadonlyArray<unknown> = [
        {
          id: "61",
          name: "Hold",
          to: { name: "On Hold", statusCategory: { key: "indeterminate" } },
        },
      ];
      const fake = fakeJira((seen) => {
        if (seen.path.endsWith("/transitions") && seen.method === "GET") {
          return { body: { transitions } };
        }
        if (seen.path.endsWith("/transitions")) return { status: 204 };
        return { body: issueJson("PROJ-3") };
      });
      const adapter = yield* adapterWith(fake);
      const ref = { sourceId, itemId: WorkItemId.make("proj-3") };
      const posts = () =>
        fake.seen.filter((seen) => seen.method === "POST" && seen.path.endsWith("/transitions"));

      yield* adapter.setStatus(
        runtime(),
        { ref, transitionId: "61", comment: "Waiting on the vendor." },
        owner,
      );
      assert.deepStrictEqual(
        posts().map((seen) => seen.body),
        [
          {
            transition: { id: "61" },
            update: {
              comment: [
                {
                  add: {
                    body: {
                      type: "doc",
                      version: 1,
                      content: [
                        {
                          type: "paragraph",
                          content: [{ type: "text", text: "Waiting on the vendor." }],
                        },
                      ],
                    },
                  },
                },
              ],
            },
          },
        ],
      );

      // A transition whose only required field is the comment is made once a comment is given.
      transitions = [
        {
          id: "62",
          name: "Hold",
          to: { name: "On Hold", statusCategory: { key: "indeterminate" } },
          fields: { comment: { required: true } },
        },
      ];
      const refused = yield* Effect.flip(
        adapter.setStatus(runtime(), { ref, transitionId: "62" }, owner),
      );
      assert.strictEqual(refused._tag, "WorkUnsupported");
      yield* adapter.setStatus(runtime(), { ref, transitionId: "62", comment: "Why." }, owner);
      assert.strictEqual(posts().length, 2);
      assert.deepStrictEqual(posts()[1]?.body, {
        transition: { id: "62" },
        update: {
          comment: [
            {
              add: {
                body: {
                  type: "doc",
                  version: 1,
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Why." }] }],
                },
              },
            },
          ],
        },
      });
    }),
  );

  describe("the scope fingerprint", () => {
    const paragraph = (text: string) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    });
    const read = (description: unknown) =>
      Effect.gen(function* () {
        const fake = fakeJira((seen) =>
          seen.path.endsWith("/comment")
            ? { body: { comments: [] } }
            : { body: issueJson("PROJ-4", { description }) },
        );
        const adapter = yield* adapterWith(fake);
        return yield* adapter.get(runtime(), WorkItemId.make("PROJ-4"));
      });
    const doc = (...content: ReadonlyArray<unknown>) => ({ type: "doc", content });

    it.effect("sees an edit past the wire cap, which the served body cannot show", () =>
      Effect.gen(function* () {
        const long = "a".repeat(70_000);
        const before = yield* read(doc(paragraph(`${long} Writes CSV.`)));
        const after = yield* read(doc(paragraph(`${long} Writes CSV and PDF.`)));
        assert.isTrue(before.bodyTruncated);
        assert.strictEqual(after.body, before.body);
        assert.notStrictEqual(after.scopeFingerprint, before.scopeFingerprint);
      }),
    );

    it.effect("sees an edit inside what a lossy body shows only as a placeholder", () =>
      Effect.gen(function* () {
        const table = (cell: string) => ({
          type: "table",
          content: [{ type: "tableRow", content: [paragraph(cell)] }],
        });
        const before = yield* read(doc(paragraph("Steps"), table("Writes CSV.")));
        const after = yield* read(doc(paragraph("Steps"), table("Writes PDF.")));
        assert.strictEqual(before.bodyFidelity, "lossy");
        assert.strictEqual(after.body, before.body);
        assert.notStrictEqual(after.scopeFingerprint, before.scopeFingerprint);
      }),
    );

    it.effect("reads an exact body as what the same text written whole fingerprints", () =>
      Effect.gen(function* () {
        const detail = yield* read(doc(paragraph("Steps")));
        assert.strictEqual(detail.bodyFidelity, "exact");
        assert.strictEqual(
          detail.scopeFingerprint,
          workItemContentFingerprint({
            kind: "jira",
            title: detail.title,
            body: detail.body,
            bodyTruncated: false,
            bodyFidelity: "exact",
          }),
        );
      }),
    );
  });

  it.effect("reads the status of each issue a Blocks link names, either way", () =>
    Effect.gen(function* () {
      const fake = fakeJira((seen) =>
        seen.path.endsWith("/comment")
          ? { body: { comments: [] } }
          : {
              body: issueJson("PROJ-4", {
                issuelinks: [
                  {
                    type: { name: "Blocks" },
                    inwardIssue: {
                      key: "PROJ-1",
                      fields: { status: { name: "Shipped", statusCategory: { key: "done" } } },
                    },
                  },
                  {
                    type: { name: "Blocks" },
                    outwardIssue: {
                      key: "PROJ-9",
                      fields: { status: { statusCategory: { key: "indeterminate" } } },
                    },
                  },
                  { type: { name: "Blocks" }, outwardIssue: { key: "PROJ-10" } },
                  {
                    type: { name: "Relates" },
                    inwardIssue: {
                      key: "PROJ-2",
                      fields: { status: { statusCategory: { key: "new" } } },
                    },
                  },
                ],
              }),
            },
      );
      const adapter = yield* adapterWith(fake);
      const detail = yield* adapter.get(runtime(), WorkItemId.make("PROJ-4"));
      assert.deepStrictEqual(detail.blockedBy, []);
      assert.deepStrictEqual([...detail.blocking], ["PROJ-9", "PROJ-10"]);
      assert.deepStrictEqual(detail.related, [
        { itemId: WorkItemId.make("PROJ-1"), key: "PROJ-1", status: "done", statusName: "Shipped" },
        { itemId: WorkItemId.make("PROJ-9"), key: "PROJ-9", status: "in_progress" },
      ]);
    }),
  );

  it.effect("refuses to overwrite a description it could not show", () =>
    Effect.gen(function* () {
      const fake = fakeJira((seen) =>
        seen.path.endsWith("/comment")
          ? { body: { comments: [] } }
          : {
              body: issueJson("PROJ-4", {
                description: { type: "doc", content: [{ type: "table", content: [] }] },
              }),
            },
      );
      const adapter = yield* adapterWith(fake);
      const detail = yield* adapter.get(runtime(), WorkItemId.make("PROJ-4"));
      assert.strictEqual(detail.bodyFidelity, "lossy");
      const error = yield* Effect.flip(
        adapter.update(
          runtime(),
          {
            ref: { sourceId, itemId: WorkItemId.make("PROJ-4") },
            body: "new",
            expectedRevision: detail.revision,
          },
          owner,
        ),
      );
      assert.strictEqual(error._tag, "WorkUnsupported");
      assert.isFalse(fake.seen.some((seen) => seen.method === "PUT"));
    }),
  );

  it.effect("creates with a preferred issue type and names refused fields", () =>
    Effect.gen(function* () {
      let createAnswer: Answer = { body: { id: "10009", key: "PROJ-9" } };
      const fake = fakeJira((seen) => {
        if (seen.path.endsWith("/issuetypes")) {
          return {
            body: {
              issueTypes: [
                { id: "1", name: "Bug" },
                { id: "2", name: "Sub-task", subtask: true },
                { id: "3", name: "Task" },
              ],
            },
          };
        }
        if (seen.method === "POST" && seen.path === "/rest/api/3/issue") return createAnswer;
        return { body: issueJson("PROJ-9") };
      });
      const adapter = yield* adapterWith(fake);
      const created = yield* adapter.create(
        runtime(),
        { sourceId, title: "New", body: "**Do** it", priority: "low" },
        owner,
      );
      assert.strictEqual(created.key, "PROJ-9");
      const post = fake.seen.find(
        (seen) => seen.method === "POST" && seen.path === "/rest/api/3/issue",
      );
      const fields = (post!.body as { fields: Record<string, unknown> }).fields;
      assert.deepStrictEqual(fields.issuetype, { id: "3" });
      assert.deepStrictEqual(fields.priority, { name: "Low" });
      assert.strictEqual((fields.description as { type: string }).type, "doc");

      createAnswer = { status: 400, body: { errors: { summary: "You must specify a summary." } } };
      const invalid = yield* Effect.flip(
        adapter.create(runtime(), { sourceId, title: "x" }, owner),
      );
      assert.strictEqual(invalid._tag, "WorkInvalid");
      assert.include(invalid.message, "summary: You must specify a summary.");
    }),
  );

  describe("issue types", () => {
    const epic = { issuetype: { id: "10000", name: "Epic" } };

    it.effect("a listed and a read issue carry their type", () =>
      Effect.gen(function* () {
        const fake = fakeJira((seen) =>
          seen.path === "/rest/api/3/search/jql"
            ? { body: { issues: [issueJson("PROJ-7", epic), issueJson("PROJ-8")] } }
            : seen.path.endsWith("/comment")
              ? { body: { comments: [] } }
              : { body: issueJson("PROJ-7", { issuetype: { id: "10001", name: "Story" } }) },
        );
        const adapter = yield* adapterWith(fake);
        const listed = yield* adapter.list(runtime(), { sourceId, limit: 20 });
        assert.deepStrictEqual(listed.items[0]?.nativeType, { id: "10000", name: "Epic" });
        assert.isFalse("nativeType" in listed.items[1]!);
        const read = yield* adapter.get(runtime(), WorkItemId.make("PROJ-7"));
        assert.deepStrictEqual(read.nativeType, { id: "10001", name: "Story" });
      }),
    );

    const creating = () => {
      const fake = fakeJira((seen) => {
        if (seen.path.endsWith("/issuetypes")) {
          return {
            body: {
              issueTypes: [
                { id: "10000", name: "Epic" },
                { id: "1", name: "Bug" },
                { id: "2", name: "Sub-task", subtask: true },
                { id: "3", name: "Task" },
              ],
            },
          };
        }
        if (seen.method === "POST" && seen.path === "/rest/api/3/issue") {
          return { body: { id: "10009", key: "PROJ-9" } };
        }
        return { body: issueJson("PROJ-9", epic) };
      });
      const posted = () =>
        fake.seen
          .filter((seen) => seen.method === "POST" && seen.path === "/rest/api/3/issue")
          .map((seen) => (seen.body as { fields: Record<string, unknown> }).fields);
      return { fake, posted };
    };

    it.effect.each(["Epic", "epic", " EPIC "])("creates the type named %j", (type) =>
      Effect.gen(function* () {
        const { fake, posted } = creating();
        const adapter = yield* adapterWith(fake);
        const created = yield* adapter.create(runtime(), { sourceId, title: "New", type }, owner);
        assert.deepStrictEqual(created.nativeType, { id: "10000", name: "Epic" });
        assert.deepStrictEqual(
          posted().map((fields) => fields.issuetype),
          [{ id: "10000" }],
        );
      }),
    );

    it.effect("offers the project's creatable types a create without a parent takes", () =>
      Effect.gen(function* () {
        const { fake } = creating();
        const adapter = yield* adapterWith(fake);
        const types = yield* adapter.creatableTypes!(runtime());
        assert.deepStrictEqual(types, { types: ["Epic", "Bug", "Task"], defaultType: "Task" });
      }),
    );

    it.effect("refuses an unknown type with the creatable names and posts nothing", () =>
      Effect.gen(function* () {
        const { fake, posted } = creating();
        const adapter = yield* adapterWith(fake);
        const error = yield* Effect.flip(
          adapter.create(runtime(), { sourceId, title: "New", type: "Feature" }, owner),
        );
        assert.strictEqual(error._tag, "WorkInvalid");
        assert.include(error.message, "Epic, Bug, Sub-task, Task");
        assert.deepStrictEqual(posted(), []);
      }),
    );

    it.effect("takes a sub-task type only with a parent", () =>
      Effect.gen(function* () {
        const { fake, posted } = creating();
        const adapter = yield* adapterWith(fake);
        const error = yield* Effect.flip(
          adapter.create(runtime(), { sourceId, title: "New", type: "sub-task" }, owner),
        );
        assert.strictEqual(error._tag, "WorkInvalid");
        assert.include(error.message, "parent");
        assert.deepStrictEqual(posted(), []);

        yield* adapter.create(
          runtime(),
          { sourceId, title: "New", type: "Sub-task", parent: WorkItemId.make("PROJ-1") },
          owner,
        );
        assert.deepStrictEqual(posted()[0]?.issuetype, { id: "2" });
        assert.deepStrictEqual(posted()[0]?.parent, { key: "PROJ-1" });
      }),
    );

    it.effect("creates with an estimate as the original estimate and sets nothing else", () =>
      Effect.gen(function* () {
        const { fake, posted } = creating();
        const adapter = yield* adapterWith(fake);
        yield* adapter.create(runtime(), { sourceId, title: "New", estimate: "1d 4h" }, owner);
        yield* adapter.create(runtime(), { sourceId, title: "Plain" }, owner);
        const [estimated, plain] = posted();
        assert.deepStrictEqual(estimated?.timetracking, { originalEstimate: "1d 4h" });
        assert.notProperty(plain, "timetracking");
      }),
    );

    it.effect("creates assigned to an account, unassigned, or with the project's default", () =>
      Effect.gen(function* () {
        const { fake, posted } = creating();
        const adapter = yield* adapterWith(fake);
        yield* adapter.create(runtime(), { sourceId, title: "Mine", assignee: "acc-1" }, owner);
        yield* adapter.create(runtime(), { sourceId, title: "Nobody's", assignee: null }, owner);
        yield* adapter.create(runtime(), { sourceId, title: "Default" }, owner);
        const [assigned, unassigned, plain] = posted();
        assert.deepStrictEqual(assigned?.assignee, { accountId: "acc-1" });
        assert.propertyVal(unassigned, "assignee", null);
        assert.notProperty(plain, "assignee");
      }),
    );

    describe("estimates", () => {
      const withFields = (fieldIds: ReadonlyArray<string>, status = 200) => {
        const fake = fakeJira((seen) => {
          if (seen.path.endsWith("/issuetypes")) {
            return {
              body: {
                issueTypes: [
                  { id: "1", name: "Bug" },
                  { id: "3", name: "Task" },
                ],
              },
            };
          }
          if (seen.path.startsWith("/rest/api/3/issue/createmeta/PROJ/issuetypes/")) {
            return status === 200
              ? { body: { values: fieldIds.map((fieldId) => ({ fieldId })) } }
              : { status, body: { errorMessages: ["No"] } };
          }
          return { body: issueJson("PROJ-9") };
        });
        return fake;
      };

      it.effect("are taken by a type whose create metadata lists time tracking", () =>
        Effect.gen(function* () {
          const fake = withFields(["summary", "timetracking"]);
          const adapter = yield* adapterWith(fake);
          assert.isTrue(yield* adapter.estimates!(runtime(), { type: "bug" }));
          assert.isTrue(yield* adapter.estimates!(runtime(), {}));
          assert.deepStrictEqual(
            fake.seen.filter((seen) => seen.path.includes("/issuetypes/")).map((seen) => seen.path),
            [
              "/rest/api/3/issue/createmeta/PROJ/issuetypes/1",
              "/rest/api/3/issue/createmeta/PROJ/issuetypes/3",
            ],
          );
        }),
      );

      it.effect("are not taken by a type whose create metadata leaves it out", () =>
        Effect.gen(function* () {
          const adapter = yield* adapterWith(withFields(["summary"]));
          assert.isFalse(yield* adapter.estimates!(runtime(), { type: "Task" }));
        }),
      );
    });

    it.effect("creates a Task as before when no type is named", () =>
      Effect.gen(function* () {
        const { fake, posted } = creating();
        const adapter = yield* adapterWith(fake);
        yield* adapter.create(runtime(), { sourceId, title: "New" }, owner);
        assert.deepStrictEqual(
          posted().map((fields) => fields.issuetype),
          [{ id: "3" }],
        );
      }),
    );
  });

  describe("a source limited to one label", () => {
    const labelled = () =>
      runtime({
        config: { ...runtime().config, label: "repo-a" } as WorkSourceRuntime["config"],
      });
    const created = () => {
      const fake = fakeJira((seen) => {
        if (seen.path.endsWith("/issuetypes")) {
          return { body: { issueTypes: [{ id: "3", name: "Task" }] } };
        }
        if (seen.method === "POST" && seen.path === "/rest/api/3/issue") {
          return { body: { id: "10009", key: "PROJ-9" } };
        }
        return { body: issueJson("PROJ-9") };
      });
      const posted = () =>
        fake.seen
          .filter((seen) => seen.method === "POST" && seen.path === "/rest/api/3/issue")
          .map((seen) => (seen.body as { fields: Record<string, unknown> }).fields.labels);
      return { fake, posted };
    };

    it.effect("creates with the label beside the item's own, once", () =>
      Effect.gen(function* () {
        const { fake, posted } = created();
        const adapter = yield* adapterWith(fake);
        yield* adapter.create(labelled(), { sourceId, title: "Plain" }, owner);
        yield* adapter.create(labelled(), { sourceId, title: "Own", labels: ["auth"] }, owner);
        yield* adapter.create(
          labelled(),
          { sourceId, title: "Named", labels: ["repo-a", "auth"] },
          owner,
        );
        yield* adapter.create(runtime(), { sourceId, title: "Unlabelled" }, owner);
        assert.deepStrictEqual(posted(), [
          ["repo-a"],
          ["auth", "repo-a"],
          ["repo-a", "auth"],
          undefined,
        ]);
      }),
    );

    it.effect("leaves its label off an item that names another repository's", () =>
      Effect.gen(function* () {
        const { fake, posted } = created();
        const adapter = yield* adapterWith(fake);
        const split = runtime({
          config: { ...runtime().config, label: "repo-a" } as WorkSourceRuntime["config"],
          repositories: [
            { sourceId, projectId: ProjectId.make("p"), label: "repo-a" },
            {
              sourceId: WorkSourceId.make("7a0c2d3f-4e5b-4c6d-9e7f-8091a2b3c4d5"),
              projectId: ProjectId.make("q"),
              label: "repo-b",
            },
          ],
        });
        yield* adapter.create(split, { sourceId, title: "There", labels: ["repo-b"] }, owner);
        yield* adapter.create(split, { sourceId, title: "Here" }, owner);
        yield* adapter.create(split, { sourceId, title: "Unknown", labels: ["repo-z"] }, owner);
        assert.deepStrictEqual(posted(), [["repo-b"], ["repo-a"], ["repo-z", "repo-a"]]);
      }),
    );

    it.effect("reads an issue without the label by key and lists its children with it", () =>
      Effect.gen(function* () {
        const fake = fakeJira((seen) =>
          seen.path === "/rest/api/3/search/jql"
            ? { body: { issues: [] } }
            : seen.path.endsWith("/comment")
              ? { body: { comments: [] } }
              : { body: issueJson("PROJ-10", { labels: ["other"] }) },
        );
        const adapter = yield* adapterWith(fake);
        const read = yield* adapter.get(labelled(), WorkItemId.make("PROJ-10"));
        assert.strictEqual(read.key, "PROJ-10");
        const searched = fake.seen.find((seen) => seen.path === "/rest/api/3/search/jql");
        assert.deepInclude(searched?.body as object, {
          jql: 'project = "PROJ" AND labels = "repo-a" AND parent = "PROJ-10" ORDER BY created ASC, key ASC',
        });
      }),
    );

    it.effect("lists only labelled issues, a searched key included", () =>
      Effect.gen(function* () {
        const fake = fakeJira((seen) =>
          seen.path === "/rest/api/3/search/jql"
            ? { body: { issues: [] } }
            : { body: issueJson("PROJ-42", { labels: ["other"] }) },
        );
        const adapter = yield* adapterWith(fake);
        const listed = yield* adapter.list(labelled(), { sourceId, limit: 20, search: "PROJ-42" });
        assert.deepStrictEqual(listed.items, []);
        const searched = fake.seen.find((seen) => seen.path === "/rest/api/3/search/jql");
        assert.include((searched!.body as { jql: string }).jql, 'labels = "repo-a"');
      }),
    );
  });

  it.effect("answers the project's workflow: each status once, in category order", () =>
    Effect.gen(function* () {
      const status = (id: string, name: string, key: string) => ({
        id,
        name,
        statusCategory: { key },
      });
      const fake = fakeJira((seen) =>
        seen.path === "/rest/api/3/project/PROJ/statuses"
          ? {
              body: [
                {
                  name: "Task",
                  statuses: [
                    status("1", "Backlog", "new"),
                    status("3", "In Progress", "indeterminate"),
                    status("10", "Done", "done"),
                    status("2", "Selected", "new"),
                  ],
                },
                {
                  name: "Bug",
                  statuses: [
                    status("1", "Backlog", "new"),
                    status("4", "In Review", "indeterminate"),
                    status("10", "Done", "done"),
                    status("3", "In Progress", "indeterminate"),
                    status("5", "Triage", "new"),
                  ],
                },
              ],
            }
          : { status: 404 },
      );
      const adapter = yield* adapterWith(fake);
      assert.deepStrictEqual(yield* adapter.workflow(runtime()), [
        { id: "1", name: "Backlog", status: "todo" },
        { id: "2", name: "Selected", status: "todo" },
        { id: "5", name: "Triage", status: "todo" },
        { id: "3", name: "In Progress", status: "in_progress" },
        { id: "4", name: "In Review", status: "in_progress" },
        { id: "10", name: "Done", status: "done" },
      ]);
      assert.deepStrictEqual(
        fake.seen.map((seen) => seen.path),
        ["/rest/api/3/project/PROJ/statuses"],
      );
    }),
  );

  describe("a test of a source naming statuses to move to", () => {
    const site = (seen: Seen): Answer => {
      switch (seen.path) {
        case "/rest/api/3/myself":
          return { body: { accountId: "acc-1" } };
        case "/rest/api/3/serverInfo":
          return { body: { deploymentType: "Cloud" } };
        case "/rest/api/3/project/PROJ":
          return { body: { key: "PROJ" } };
        case "/rest/api/3/project/PROJ/statuses":
          return {
            body: [
              { statuses: [{ name: "Backlog" }, { name: "In Progress" }] },
              { statuses: [{ name: "In Progress" }, { name: "Under Review" }] },
            ],
          };
        default:
          return { status: 404 };
      }
    };
    const testOf = (moves: Record<string, string | null>) =>
      Effect.gen(function* () {
        const adapter = yield* adapterWith(fakeJira(site));
        return yield* adapter.test({
          projectId: runtime().projectId,
          config: { ...runtime().config, ...moves } as WorkSourceRuntime["config"],
          rootPath: "/repo",
          secret: TOKEN,
        });
      });

    it.effect("answers with the project's status names", () =>
      Effect.gen(function* () {
        const result = yield* testOf({ startStatus: "in progress", mergeStatus: null });
        assert.deepStrictEqual(result.statusNames, ["Backlog", "In Progress", "Under Review"]);
      }),
    );

    it.effect("refuses a name the project does not have", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(testOf({ pullRequestStatus: "Ready for QA" }));
        assert.strictEqual(error._tag, "WorkInvalid");
        assert.include(error.message, "Ready for QA");
      }),
    );
  });

  it.effect("explains a rejected token as a scoped one and never echoes it", () =>
    Effect.gen(function* () {
      const fake = fakeJira(() => ({ status: 401, body: { message: TOKEN } }));
      const adapter = yield* adapterWith(fake);
      const error = yield* Effect.flip(
        adapter.test({
          projectId: runtime().projectId,
          config: runtime().config,
          rootPath: "/repo",
          secret: TOKEN,
        }),
      );
      assert.strictEqual(error._tag, "WorkUnauthenticated");
      assert.strictEqual(error.message, SCOPED_TOKEN_MESSAGE);
      assert.notInclude(JSON.stringify(error), TOKEN);
      const missing = yield* Effect.flip(
        adapter.list(runtime({ secret: undefined }), { sourceId, limit: 50 }),
      );
      assert.strictEqual(missing._tag, "WorkUnauthenticated");
    }),
  );
  it.effect("holds only the limited issue's later writes after a per-issue limit", () =>
    Effect.gen(function* () {
      let limitNext = true;
      const fake = fakeJira((seen) => {
        if (
          seen.method === "POST" &&
          seen.path === "/rest/api/3/issue/PROJ-1/comment" &&
          limitNext
        ) {
          limitNext = false;
          return perIssueLimit;
        }
        return seen.method === "POST" && seen.path.endsWith("/comment")
          ? commentCreated
          : { body: { issues: [] } };
      });
      const adapter = yield* adapterWith(fake);
      const limited = yield* Effect.flip(
        adapter.comment(runtime(), WorkItemId.make("PROJ-1"), "a", owner),
      );
      assert.strictEqual(limited._tag, "WorkRateLimited");

      const held = yield* adapter
        .comment(runtime(), WorkItemId.make("PROJ-1"), "b", owner)
        .pipe(Effect.forkChild);
      // Another issue and the site's reads go straight through.
      yield* adapter.comment(runtime(), WorkItemId.make("PROJ-2"), "c", owner);
      yield* adapter.list(runtime(), { sourceId, limit: 50 });
      yield* TestClock.adjust("29 seconds");
      assert.deepStrictEqual(
        fake.seen.map((seen) => [seen.method, seen.path, seen.at]),
        [
          ["POST", "/rest/api/3/issue/PROJ-1/comment", 0],
          ["POST", "/rest/api/3/issue/PROJ-2/comment", 0],
          ["POST", "/rest/api/3/search/jql", 0],
        ],
      );
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(held);
      assert.deepStrictEqual(
        fake.seen.slice(3).map((seen) => [seen.path, seen.at]),
        [["/rest/api/3/issue/PROJ-1/comment", 30_000]],
      );
    }),
  );

  it.effect("pauses every background request after a site-wide limit", () =>
    Effect.gen(function* () {
      let limitNext = true;
      const fake = fakeJira((seen) => {
        if (limitNext) {
          limitNext = false;
          return {
            status: 429,
            headers: { "retry-after": "30", "ratelimit-reason": "jira-burst-based" },
          };
        }
        return seen.method === "POST" && seen.path.endsWith("/comment")
          ? commentCreated
          : { body: { issues: [] } };
      });
      const adapter = yield* adapterWith(fake);
      const limited = yield* Effect.flip(
        adapter.comment(runtime(), WorkItemId.make("PROJ-1"), "a", owner),
      );
      assert.strictEqual(limited._tag, "WorkRateLimited");
      const otherIssue = yield* Effect.flip(
        adapter.comment(runtime(), WorkItemId.make("PROJ-2"), "b", owner),
      );
      assert.strictEqual(otherIssue._tag, "WorkRateLimited");
      const read = yield* Effect.flip(adapter.list(runtime(), { sourceId, limit: 50 }));
      assert.strictEqual(read._tag, "WorkRateLimited");
      assert.strictEqual(fake.seen.length, 1);

      yield* TestClock.adjust("30 seconds");
      yield* adapter.comment(runtime(), WorkItemId.make("PROJ-2"), "b", owner);
      assert.strictEqual(fake.seen.length, 2);
    }),
  );

  it.effect("spaces each write request to one issue, including within an update", () =>
    Effect.gen(function* () {
      const fake = fakeJira((seen) =>
        seen.method === "PUT"
          ? { status: 204 }
          : seen.path.endsWith("/comment") && seen.method === "POST"
            ? commentCreated
            : { body: issueJson("PROJ-5") },
      );
      const adapter = yield* adapterWith(fake, { readRetries: 0, issueWriteSpacingMs: 2_000 });
      const ref = { sourceId, itemId: WorkItemId.make("PROJ-5") };
      const update = yield* adapter
        .update(runtime(), { ref, title: "New", assignee: "acc-2" }, owner)
        .pipe(Effect.forkChild);
      const comment = yield* adapter
        .comment(runtime(), ref.itemId, "done", owner)
        .pipe(Effect.forkChild);
      yield* advanceSeconds(60);
      yield* Fiber.join(update);
      yield* Fiber.join(comment);
      assert.deepStrictEqual(
        fake.seen
          .filter((seen) => seen.method !== "GET")
          .map((seen) => [seen.method, seen.path, seen.at]),
        [
          ["PUT", "/rest/api/3/issue/PROJ-5", 0],
          ["PUT", "/rest/api/3/issue/PROJ-5/assignee", 2_000],
          ["POST", "/rest/api/3/issue/PROJ-5/comment", 4_000],
        ],
      );
    }),
  );

  it.effect("retries reads with backoff, including the POST search, up to four attempts", () =>
    Effect.gen(function* () {
      let failures = 3;
      const fake = fakeJira(() => {
        if (failures > 0) {
          failures -= 1;
          return { status: 503 };
        }
        return { body: { issues: [] } };
      });
      const adapter = yield* adapterWith(fake, { issueWriteSpacingMs: 0 });
      const listed = yield* adapter.list(runtime(), { sourceId, limit: 50 }).pipe(Effect.forkChild);
      yield* advanceSeconds(60);
      yield* Fiber.join(listed);
      assert.strictEqual(fake.seen.length, 4);
      assert.isTrue(fake.seen.every((seen) => seen.method === "POST"));
      // Each retry waits a little longer than the one before it.
      const gaps = fake.seen.slice(1).map((seen, index) => seen.at - fake.seen[index]!.at);
      assert.isTrue(gaps.every((gap, index) => gap > 0 && (index === 0 || gap > gaps[index - 1]!)));

      failures = 10;
      const read = yield* adapter
        .get(runtime(), WorkItemId.make("PROJ-1"))
        .pipe(Effect.flip, Effect.forkChild);
      yield* advanceSeconds(60);
      const error = yield* Fiber.join(read);
      assert.strictEqual(error._tag, "WorkUnavailable");
      assert.strictEqual(fake.seen.slice(4).length, 4);
      assert.notInclude(JSON.stringify(error), TOKEN);
    }),
  );

  it.effect("never retries a write", () =>
    Effect.gen(function* () {
      const fake = fakeJira((seen) =>
        seen.method === "GET" ? { body: issueJson("PROJ-6") } : { status: 503 },
      );
      const adapter = yield* adapterWith(fake, { issueWriteSpacingMs: 0 });
      const writes = () => fake.seen.filter((seen) => seen.method !== "GET");
      const ref = { sourceId, itemId: WorkItemId.make("PROJ-6") };

      const comment = yield* adapter
        .comment(runtime(), ref.itemId, "x", owner)
        .pipe(Effect.flip, Effect.forkChild);
      yield* advanceSeconds(60);
      assert.strictEqual((yield* Fiber.join(comment))._tag, "WorkUnavailable");
      assert.strictEqual(writes().length, 1);

      const update = yield* adapter
        .update(runtime(), { ref, title: "y" }, owner)
        .pipe(Effect.flip, Effect.forkChild);
      yield* advanceSeconds(60);
      assert.strictEqual((yield* Fiber.join(update))._tag, "WorkUnavailable");
      assert.deepStrictEqual(
        writes().map((seen) => seen.method),
        ["POST", "PUT"],
      );
    }),
  );

  it.effect("serializes writes to one issue across sources on the same site", () =>
    Effect.gen(function* () {
      const fake = fakeJira((seen) =>
        seen.method === "POST" && seen.path.endsWith("/comment")
          ? commentCreated
          : { body: issueJson("PROJ-5") },
      );
      const adapter = yield* adapterWith(fake, { readRetries: 0, issueWriteSpacingMs: 2_000 });
      // A second source over the same Jira project.
      const other = runtime({
        sourceId: WorkSourceId.make("0b9d7f8e-1c2a-4e5b-9a7d-3f6e8c1b2a40"),
      });
      const first = yield* adapter
        .comment(runtime(), WorkItemId.make("PROJ-5"), "one", owner)
        .pipe(Effect.forkChild);
      const second = yield* adapter
        .comment(other, WorkItemId.make("PROJ-5"), "two", owner)
        .pipe(Effect.forkChild);
      yield* advanceSeconds(10);
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      assert.deepStrictEqual(
        fake.seen.filter((seen) => seen.method === "POST").map((seen) => seen.at),
        [0, 2_000],
      );
    }),
  );

  it.effect("reads and writes only issues of the configured project", () =>
    Effect.gen(function* () {
      const fake = fakeJira((seen) =>
        seen.path.endsWith("/comment")
          ? { body: { comments: [] } }
          : seen.path === "/rest/api/3/search/jql"
            ? { body: { issues: [issueJson("PROJ-2"), issueJson("OTHER-3")], isLast: true } }
            : // Jira answers an old key with the issue it moved to.
              { body: issueJson("OTHER-9") },
      );
      const adapter = yield* adapterWith(fake);
      const elsewhere = WorkItemId.make("other-1");
      const attempts: ReadonlyArray<Effect.Effect<object, WorkDomainError>> = [
        adapter.get(runtime(), elsewhere),
        adapter.comment(runtime(), elsewhere, "hi", owner),
        adapter.setStatus(
          runtime(),
          { ref: { sourceId, itemId: elsewhere }, status: "done" },
          owner,
        ),
        adapter.update(runtime(), { ref: { sourceId, itemId: elsewhere }, title: "x" }, owner),
        // A project whose key only starts like this one's.
        adapter.get(runtime(), WorkItemId.make("PROJECT-1")),
      ];
      for (const attempt of attempts) {
        assert.strictEqual((yield* Effect.flip(attempt))._tag, "WorkItemNotFound");
      }
      assert.deepStrictEqual(fake.seen, []);

      const moved = yield* Effect.flip(adapter.get(runtime(), WorkItemId.make("proj-1")));
      assert.strictEqual(moved._tag, "WorkItemNotFound");

      const snapshots = yield* adapter.snapshots(runtime(), [
        WorkItemId.make("PROJ-2"),
        WorkItemId.make("OTHER-3"),
      ]);
      assert.deepStrictEqual(
        snapshots.map((item) => item.ref.itemId),
        ["PROJ-2"],
      );
    }),
  );

  describe("an issue's parent", () => {
    const initiative = {
      key: "INIT-1",
      fields: {
        summary: "Revenue initiative",
        status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
        issuetype: { name: "Initiative" },
      },
    };
    const parentJson = {
      id: "20001",
      key: "INIT-1",
      fields: {
        description: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Grow revenue" }] }],
        },
      },
    };
    const issuePaths = (fake: ReturnType<typeof fakeJira>) =>
      fake.seen
        .map((seen) => seen.path)
        .filter((path) => path.startsWith("/rest/api/3/issue/") && !path.endsWith("/comment"));
    const reading = (parent: (seen: Seen) => Answer) =>
      fakeJira((seen) =>
        seen.path === "/rest/api/3/issue/INIT-1"
          ? parent(seen)
          : seen.path.endsWith("/comment")
            ? { body: { comments: [] } }
            : seen.path === "/rest/api/3/search/jql"
              ? { body: { issues: [] } }
              : { body: issueJson("PROJ-5", { parent: initiative }) },
      );

    it.effect("is named by title, status and type from the issue's own JSON", () =>
      Effect.gen(function* () {
        const fake = reading(() => ({ status: 500 }));
        const adapter = yield* adapterWith(fake);
        const read = yield* adapter.get(runtime(), WorkItemId.make("PROJ-5"));
        assert.strictEqual(read.parent, "INIT-1");
        assert.deepStrictEqual(read.parentSummary, {
          key: "INIT-1",
          title: "Revenue initiative",
          status: "in_progress",
          statusName: "In Progress",
          typeName: "Initiative",
          url: "https://acme.atlassian.net/browse/INIT-1",
          inSource: false,
        });
        assert.deepStrictEqual(issuePaths(fake), ["/rest/api/3/issue/PROJ-5"]);
      }),
    );

    it.effect("is in the source when it shares the project", () =>
      Effect.gen(function* () {
        const fake = fakeJira((seen) =>
          seen.path.endsWith("/comment")
            ? { body: { comments: [] } }
            : seen.path === "/rest/api/3/search/jql"
              ? { body: { issues: [] } }
              : { body: issueJson("PROJ-5", { parent: { ...initiative, key: "PROJ-1" } }) },
        );
        const adapter = yield* adapterWith(fake);
        const read = yield* adapter.get(runtime(), WorkItemId.make("PROJ-5"));
        assert.deepInclude(read.parentSummary!, { key: "PROJ-1", inSource: true });
      }),
    );

    it.effect("reads the description of exactly the key Jira named, in another project", () =>
      Effect.gen(function* () {
        const fake = reading(() => ({ body: parentJson }));
        const adapter = yield* adapterWith(fake);
        const read = yield* adapter.readParent!(runtime(), WorkItemId.make("PROJ-5"));
        assert.deepStrictEqual(read, {
          body: "Grow revenue",
          bodyTruncated: false,
          bodyFidelity: "exact",
        });
        assert.deepStrictEqual(issuePaths(fake), [
          "/rest/api/3/issue/PROJ-5",
          "/rest/api/3/issue/INIT-1",
        ]);
        assert.isTrue(fake.seen.every((seen) => seen.method === "GET"));
      }),
    );

    it.effect("answers null for an issue without a parent and reads nothing else", () =>
      Effect.gen(function* () {
        const fake = fakeJira(() => ({ body: issueJson("PROJ-5") }));
        const adapter = yield* adapterWith(fake);
        assert.isNull(yield* adapter.readParent!(runtime(), WorkItemId.make("PROJ-5")));
        assert.deepStrictEqual(issuePaths(fake), ["/rest/api/3/issue/PROJ-5"]);
      }),
    );

    it.effect("still refuses the parent's key, and any other, on every other path", () =>
      Effect.gen(function* () {
        const fake = reading(() => ({ body: parentJson }));
        const adapter = yield* adapterWith(fake);
        yield* adapter.readParent!(runtime(), WorkItemId.make("PROJ-5"));
        fake.seen.length = 0;
        for (const key of ["INIT-1", "OTHER-3"]) {
          const elsewhere = WorkItemId.make(key);
          const attempts: ReadonlyArray<Effect.Effect<object | null, WorkDomainError>> = [
            adapter.get(runtime(), elsewhere),
            adapter.readParent!(runtime(), elsewhere),
            adapter.comment(runtime(), elsewhere, "hi", owner),
            adapter.setStatus(
              runtime(),
              { ref: { sourceId, itemId: elsewhere }, status: "done" },
              owner,
            ),
            adapter.update(runtime(), { ref: { sourceId, itemId: elsewhere }, title: "x" }, owner),
            adapter.findComment(runtime(), elsewhere, "hi"),
          ];
          for (const attempt of attempts) {
            assert.strictEqual((yield* Effect.flip(attempt))._tag, "WorkItemNotFound");
          }
        }
        assert.deepStrictEqual(fake.seen, []);
      }),
    );

    it.effect.each([
      [404, "Jira found no issue INIT-1 this account can see; it may be deleted or hidden."],
      [403, "Jira does not let this account read INIT-1."],
    ] as const)(
      "keeps the summary and says why a parent answering %d is unreadable",
      ([status, reason]) =>
        Effect.gen(function* () {
          const fake = reading(() => ({ status, body: { errorMessages: ["No"] } }));
          const adapter = yield* adapterWith(fake);
          const read = yield* adapter.get(runtime(), WorkItemId.make("PROJ-5"));
          assert.deepInclude(read.parentSummary!, { key: "INIT-1", title: "Revenue initiative" });
          const parent = yield* adapter.readParent!(runtime(), WorkItemId.make("PROJ-5"));
          assert.deepStrictEqual(parent, { unreadable: reason });
        }),
    );
  });

  describe("a search that names an issue", () => {
    const textResults = [issueJson("PROJ-9"), issueJson("PROJ-42"), issueJson("PROJ-8")];
    const searchFor = (issue: (path: string) => Answer) =>
      fakeJira((seen) =>
        seen.path === "/rest/api/3/search/jql"
          ? { body: { issues: textResults, nextPageToken: "T2" } }
          : issue(seen.path),
      );
    const doneEpic = (key: string) =>
      issueJson(key, {
        summary: "Old epic",
        status: { name: "Done", statusCategory: { key: "done" } },
        resolution: { name: "Done" },
        labels: [],
      });
    const issueReads = (fake: ReturnType<typeof fakeJira>) =>
      fake.seen.filter((seen) => seen.path.startsWith("/rest/api/3/issue/")).map((s) => s.path);

    it.effect.each(["proj-42", " PROJ-42 ", "42"])(
      "lists the issue %j names first, whatever the filters, with no second copy",
      (search) =>
        Effect.gen(function* () {
          const fake = searchFor((path) =>
            path === "/rest/api/3/issue/PROJ-42" ? { body: doneEpic("PROJ-42") } : { status: 404 },
          );
          const adapter = yield* adapterWith(fake);
          const result = yield* adapter.list(runtime(), {
            sourceId,
            limit: 50,
            search,
            statuses: ["in_progress"],
            labels: ["auth"],
            assignee: "me",
          });
          assert.deepStrictEqual(
            result.items.map((item) => item.key),
            ["PROJ-42", "PROJ-9", "PROJ-8"],
          );
          assert.strictEqual(result.items[0]?.title, "Old epic");
          assert.strictEqual(result.items[0]?.status, "done");
          assert.strictEqual(result.nextCursor, "T2");
          assert.deepStrictEqual(issueReads(fake), ["/rest/api/3/issue/PROJ-42"]);
        }),
    );

    it.effect(
      "lists a closed issue its key names first on a list of open items, whatever the filters",
      () =>
        Effect.gen(function* () {
          const fake = searchFor((path) =>
            path === "/rest/api/3/issue/PROJ-12" ? { body: doneEpic("PROJ-12") } : { status: 404 },
          );
          const adapter = yield* adapterWith(fake);
          const result = yield* adapter.list(runtime(), {
            sourceId,
            limit: 50,
            search: "PROJ-12",
            statuses: ["todo", "in_progress", "unknown"],
            assignedTo: "557058:teammate",
            types: ["Bug"],
            statusNames: ["In Review"],
          });
          assert.deepStrictEqual(
            result.items.map((item) => [item.key, item.status]),
            [
              ["PROJ-12", "done"],
              ["PROJ-9", "in_progress"],
              ["PROJ-42", "in_progress"],
              ["PROJ-8", "in_progress"],
            ],
          );
        }),
    );

    it.effect("lists the text results alone for another project's key", () =>
      Effect.gen(function* () {
        const fake = searchFor(() => ({ body: doneEpic("OTHER-42") }));
        const adapter = yield* adapterWith(fake);
        const result = yield* adapter.list(runtime(), { sourceId, limit: 50, search: "other-42" });
        assert.deepStrictEqual(
          result.items.map((item) => item.key),
          ["PROJ-9", "PROJ-42", "PROJ-8"],
        );
        assert.deepStrictEqual(issueReads(fake), []);
      }),
    );

    it.effect.each([
      ["missing", { status: 404, body: { errorMessages: ["Issue does not exist"] } }],
      ["moved out of the project", { body: doneEpic("OTHER-1") }],
      ["unreadable", { status: 500 }],
    ] as const)("lists the text results alone when the issue is %s", ([, answer]) =>
      Effect.gen(function* () {
        const fake = searchFor(() => answer);
        const adapter = yield* adapterWith(fake);
        const result = yield* adapter.list(runtime(), { sourceId, limit: 50, search: "PROJ-404" });
        assert.deepStrictEqual(
          result.items.map((item) => item.key),
          ["PROJ-9", "PROJ-42", "PROJ-8"],
        );
        assert.deepStrictEqual(issueReads(fake), ["/rest/api/3/issue/PROJ-404"]);
      }),
    );

    it.effect("reads the issue for the first page only", () =>
      Effect.gen(function* () {
        const fake = searchFor(() => ({ body: doneEpic("PROJ-77") }));
        const adapter = yield* adapterWith(fake);
        const query = { sourceId, limit: 50, search: "PROJ-77" };
        const first = yield* adapter.list(runtime(), query);
        assert.deepStrictEqual(
          first.items.map((item) => item.key),
          ["PROJ-77", "PROJ-9", "PROJ-42", "PROJ-8"],
        );
        const later = yield* adapter.list(runtime(), { ...query, cursor: first.nextCursor! });
        assert.deepStrictEqual(
          later.items.map((item) => item.key),
          ["PROJ-9", "PROJ-42", "PROJ-8"],
        );
        assert.deepStrictEqual(issueReads(fake), ["/rest/api/3/issue/PROJ-77"]);
      }),
    );
  });
  describe("an issue's children", () => {
    const subtask = {
      key: "PROJ-12",
      fields: { summary: "Write docs", status: { statusCategory: { key: "new" } } },
    };
    const epicReading = (search: (seen: Seen) => Answer) =>
      fakeJira((seen) =>
        seen.path === "/rest/api/3/search/jql"
          ? search(seen)
          : seen.path.endsWith("/comment")
            ? { body: { comments: [] } }
            : { body: issueJson("PROJ-10", { subtasks: [subtask] }) },
      );

    it.effect("are the sub-tasks and the project's issues under it, oldest first, once each", () =>
      Effect.gen(function* () {
        const fake = epicReading(() => ({
          body: {
            issues: [
              issueJson("PROJ-11", { summary: "First story" }),
              issueJson("PROJ-12", { summary: "Write docs", status: subtask.fields.status }),
              issueJson("PROJ-14", {
                summary: "Second story",
                status: { statusCategory: { key: "done" } },
              }),
            ],
          },
        }));
        const adapter = yield* adapterWith(fake);
        const read = yield* adapter.get(runtime(), WorkItemId.make("PROJ-10"));
        assert.deepStrictEqual(read.children, [
          {
            itemId: WorkItemId.make("PROJ-11"),
            key: "PROJ-11",
            title: "First story",
            status: "in_progress",
          },
          {
            itemId: WorkItemId.make("PROJ-12"),
            key: "PROJ-12",
            title: "Write docs",
            status: "todo",
          },
          {
            itemId: WorkItemId.make("PROJ-14"),
            key: "PROJ-14",
            title: "Second story",
            status: "done",
          },
        ]);
        const searched = fake.seen.find((seen) => seen.path === "/rest/api/3/search/jql");
        assert.deepInclude(searched?.body as object, {
          jql: 'project = "PROJ" AND parent = "PROJ-10" ORDER BY created ASC, key ASC',
          maxResults: 50,
        });
      }),
    );

    it.effect("leave out an issue of another project", () =>
      Effect.gen(function* () {
        const fake = epicReading(() => ({
          body: { issues: [issueJson("OTHER-3"), issueJson("PROJ-11")] },
        }));
        const adapter = yield* adapterWith(fake);
        const read = yield* adapter.get(runtime(), WorkItemId.make("PROJ-10"));
        assert.deepStrictEqual(
          read.children.map((child) => child.key),
          ["PROJ-11", "PROJ-12"],
        );
      }),
    );

    it.effect("keep the sub-tasks when the children search fails", () =>
      Effect.gen(function* () {
        const fake = epicReading(() => ({ status: 500, body: { errorMessages: ["boom"] } }));
        const adapter = yield* adapterWith(fake);
        const read = yield* adapter.get(runtime(), WorkItemId.make("PROJ-10"));
        assert.strictEqual(read.key, "PROJ-10");
        assert.deepStrictEqual(
          read.children.map((child) => child.key),
          ["PROJ-12"],
        );
      }),
    );

    it.effect("narrow a list to one parent", () =>
      Effect.gen(function* () {
        const fake = fakeJira(() => ({ body: { issues: [issueJson("PROJ-11")] } }));
        const adapter = yield* adapterWith(fake);
        const listed = yield* adapter.list(runtime(), {
          sourceId,
          limit: 20,
          parent: WorkItemId.make("proj-10"),
        });
        assert.deepStrictEqual(
          listed.items.map((item) => item.key),
          ["PROJ-11"],
        );
        assert.include((fake.seen[0]!.body as { jql: string }).jql, 'AND parent = "PROJ-10"');
      }),
    );
  });

  describe("blockers", () => {
    interface Link {
      readonly id: string;
      readonly type: string;
      readonly inward: string;
      readonly outward: string;
    }

    /**
     * A Jira with issue links: each issue lists a link with the other issue on the side Jira
     * names, so the blocked (outward) issue sees its blocker as `inwardIssue`.
     */
    const linkedJira = (
      options: {
        readonly links?: ReadonlyArray<Link>;
        readonly linkTypes?: ReadonlyArray<string>;
        readonly failLinkTo?: string;
      } = {},
    ) => {
      const links: Array<Link> = [...(options.links ?? [])];
      let nextId = 100;
      const linked = (other: string) => ({
        key: other,
        fields: { status: { statusCategory: { key: "new" } } },
      });
      const fake = fakeJira((seen) => {
        if (seen.path === "/rest/api/3/issueLinkType") {
          return {
            body: {
              issueLinkTypes: (options.linkTypes ?? ["Blocks", "Relates"]).map((name) => ({
                id: name,
                name,
              })),
            },
          };
        }
        if (seen.path.endsWith("/issuetypes"))
          return { body: { issueTypes: [{ id: "3", name: "Task" }] } };
        if (seen.method === "POST" && seen.path === "/rest/api/3/issue") {
          return { status: 201, body: { id: "10009", key: "PROJ-9" } };
        }
        if (seen.method === "POST" && seen.path === "/rest/api/3/issueLink") {
          const body = seen.body as {
            type: { name: string };
            inwardIssue: { key: string };
            outwardIssue: { key: string };
          };
          if (body.inwardIssue.key === options.failLinkTo) {
            return { status: 400, body: { errorMessages: ["Issue linking is restricted."] } };
          }
          nextId += 1;
          links.push({
            id: String(nextId),
            type: body.type.name,
            inward: body.inwardIssue.key,
            outward: body.outwardIssue.key,
          });
          return { status: 201 };
        }
        if (seen.method === "DELETE" && seen.path.startsWith("/rest/api/3/issueLink/")) {
          const id = seen.path.slice("/rest/api/3/issueLink/".length);
          const at = links.findIndex((link) => link.id === id);
          if (at === -1) return { status: 404 };
          links.splice(at, 1);
          return { status: 204 };
        }
        const key = seen.path.split("/").at(-1)!;
        return {
          body: issueJson(key, {
            issuelinks: links.flatMap((link): ReadonlyArray<Record<string, unknown>> =>
              link.outward === key
                ? [{ id: link.id, type: { name: link.type }, inwardIssue: linked(link.inward) }]
                : link.inward === key
                  ? [{ id: link.id, type: { name: link.type }, outwardIssue: linked(link.outward) }]
                  : [],
            ),
          }),
        };
      });
      return { fake, links };
    };

    const writes = (fake: ReturnType<typeof fakeJira>) =>
      fake.seen.filter((seen) => seen.method !== "GET" && !seen.path.endsWith("/search/jql"));
    const blockedBy = (item: { readonly blockedBy: ReadonlyArray<string> }) =>
      [...item.blockedBy].toSorted();
    const existing: ReadonlyArray<Link> = [
      { id: "1", type: "Blocks", inward: "PROJ-1", outward: "PROJ-9" },
      { id: "2", type: "Blocks", inward: "PROJ-2", outward: "PROJ-9" },
      { id: "3", type: "Relates", inward: "PROJ-3", outward: "PROJ-9" },
    ];
    const blockers = (...keys: ReadonlyArray<string>) => keys.map((key) => WorkItemId.make(key));
    const ref = { sourceId, itemId: WorkItemId.make("PROJ-9") };

    it.effect("are writable on a Jira item", () =>
      Effect.gen(function* () {
        const adapter = yield* adapterWith(fakeJira(() => ({ body: {} })));
        assert.include(adapter.capabilities.fields, "blockedBy");
      }),
    );

    it.effect("create posts one Blocks link per blocker and reads back blocked by both", () =>
      Effect.gen(function* () {
        const { fake, links } = linkedJira();
        const adapter = yield* adapterWith(fake);
        const created = yield* adapter.create(
          runtime(),
          { sourceId, title: "New", blockedBy: blockers("proj-1", "PROJ-2") },
          owner,
        );
        assert.deepStrictEqual(blockedBy(created), ["PROJ-1", "PROJ-2"]);
        const posts = fake.seen.filter((seen) => seen.path === "/rest/api/3/issueLink");
        assert.deepStrictEqual(
          posts.map((post) => post.body),
          ["PROJ-1", "PROJ-2"].map((key) => ({
            type: { name: "Blocks" },
            inwardIssue: { key },
            outwardIssue: { key: "PROJ-9" },
          })),
        );
        assert.strictEqual(links.length, 2);
      }),
    );

    it.effect("update to one blocker deletes exactly the other link", () =>
      Effect.gen(function* () {
        const { fake, links } = linkedJira({ links: existing });
        const adapter = yield* adapterWith(fake);
        const updated = yield* adapter.update(
          runtime(),
          { ref, blockedBy: blockers("PROJ-1") },
          owner,
        );
        assert.deepStrictEqual(blockedBy(updated), ["PROJ-1"]);
        assert.deepStrictEqual(
          writes(fake).map((seen) => `${seen.method} ${seen.path}`),
          ["DELETE /rest/api/3/issueLink/2"],
        );
        assert.deepStrictEqual(
          links.map((link) => link.id),
          ["1", "3"],
        );
      }),
    );

    it.effect("update adds only the missing blockers and leaves listed ones alone", () =>
      Effect.gen(function* () {
        const { fake } = linkedJira({ links: existing });
        const adapter = yield* adapterWith(fake);
        const updated = yield* adapter.update(
          runtime(),
          { ref, blockedBy: blockers("PROJ-1", "PROJ-2", "PROJ-4") },
          owner,
        );
        assert.deepStrictEqual(blockedBy(updated), ["PROJ-1", "PROJ-2", "PROJ-4"]);
        assert.deepStrictEqual(
          writes(fake).map((seen) => [seen.method, seen.path, seen.body]),
          [
            [
              "POST",
              "/rest/api/3/issueLink",
              {
                type: { name: "Blocks" },
                inwardIssue: { key: "PROJ-4" },
                outwardIssue: { key: "PROJ-9" },
              },
            ],
          ],
        );
      }),
    );

    it.effect("update to none deletes both Blocks links and leaves the Relates link", () =>
      Effect.gen(function* () {
        const { fake, links } = linkedJira({ links: existing });
        const adapter = yield* adapterWith(fake);
        const updated = yield* adapter.update(runtime(), { ref, blockedBy: [] }, owner);
        assert.deepStrictEqual(blockedBy(updated), []);
        assert.deepStrictEqual(
          writes(fake).map((seen) => `${seen.method} ${seen.path}`),
          ["DELETE /rest/api/3/issueLink/1", "DELETE /rest/api/3/issueLink/2"],
        );
        assert.deepStrictEqual(links, [existing[2]]);
      }),
    );

    it.effect("a blocker of another project is refused before anything is written", () =>
      Effect.gen(function* () {
        const { fake, links } = linkedJira({ links: existing });
        const adapter = yield* adapterWith(fake);
        const created = yield* Effect.flip(
          adapter.create(
            runtime(),
            { sourceId, title: "New", blockedBy: blockers("PROJ-1", "OTHER-4") },
            owner,
          ),
        );
        const updated = yield* Effect.flip(
          adapter.update(runtime(), { ref, blockedBy: blockers("OTHER-4") }, owner),
        );
        for (const error of [created, updated]) {
          assert.strictEqual(error._tag, "WorkInvalid");
          assert.include(error.message, "OTHER-4");
        }
        assert.deepStrictEqual(writes(fake), []);
        assert.deepStrictEqual(links, existing);
      }),
    );

    it.effect("a failing link post still returns the created issue without that blocker", () =>
      Effect.gen(function* () {
        const { fake } = linkedJira({ failLinkTo: "PROJ-2" });
        const adapter = yield* adapterWith(fake);
        const created = yield* adapter.create(
          runtime(),
          { sourceId, title: "New", blockedBy: blockers("PROJ-1", "PROJ-2") },
          owner,
        );
        assert.strictEqual(created.key, "PROJ-9");
        assert.deepStrictEqual(blockedBy(created), ["PROJ-1"]);
        assert.strictEqual(
          fake.seen.filter((seen) => seen.path === "/rest/api/3/issueLink").length,
          2,
        );
      }),
    );

    it.effect("a site without a Blocks link type refuses as unsupported and writes nothing", () =>
      Effect.gen(function* () {
        const { fake } = linkedJira({ linkTypes: ["Relates"] });
        const adapter = yield* adapterWith(fake);
        const created = yield* Effect.flip(
          adapter.create(
            runtime(),
            { sourceId, title: "New", blockedBy: blockers("PROJ-1") },
            owner,
          ),
        );
        const updated = yield* Effect.flip(
          adapter.update(runtime(), { ref, blockedBy: blockers("PROJ-1") }, owner),
        );
        for (const error of [created, updated]) {
          assert.strictEqual(error._tag, "WorkUnsupported");
          assert.include(error.message, "Blocks");
        }
        assert.deepStrictEqual(writes(fake), []);
      }),
    );
  });

  describe("time", () => {
    const worklog = (id: string, started: string, accountId: string, timeSpent = "1h") => ({
      id,
      author: { accountId, displayName: accountId === "me-1" ? "Me" : "Ann" },
      comment: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: `Note ${id}` }] }],
      },
      started,
      timeSpent,
      timeSpentSeconds: 3600,
    });
    const tracked = {
      timetracking: {
        originalEstimate: "1d",
        remainingEstimate: "5h",
        timeSpent: "3h",
        originalEstimateSeconds: 28_800,
        remainingEstimateSeconds: 18_000,
        timeSpentSeconds: 10_800,
      },
    };
    const reading = (fields: Record<string, unknown>, worklogs?: unknown) =>
      fakeJira((seen) => {
        if (seen.path.endsWith("/comment")) return { body: { comments: [] } };
        if (seen.path === "/rest/api/3/search/jql") return { body: { issues: [] } };
        if (seen.path === "/rest/api/3/myself") return { body: { accountId: "me-1" } };
        if (seen.path.endsWith("/worklog")) return { body: worklogs };
        return { body: issueJson("PROJ-4", fields) };
      });

    it.effect("reads an issue's totals and its logs, newest first, marking the account's own", () =>
      Effect.gen(function* () {
        const fake = reading({
          ...tracked,
          worklog: {
            startAt: 0,
            total: 2,
            worklogs: [
              worklog("100", "2026-12-08T09:00:00.000+0000", "acc-1"),
              worklog("101", "2026-12-09T09:00:00.000+0000", "me-1", "2h"),
            ],
          },
        });
        const adapter = yield* adapterWith(fake);
        const read = yield* adapter.get(runtime(), WorkItemId.make("PROJ-4"));
        assert.deepStrictEqual(read.time, {
          originalEstimate: "1d",
          originalEstimateSeconds: 28_800,
          timeSpent: "3h",
          timeSpentSeconds: 10_800,
          remaining: "5h",
          remainingSeconds: 18_000,
          logs: [
            {
              id: "101",
              author: { id: "me-1", label: "Me" },
              timeSpent: "2h",
              seconds: 3600,
              startedAt: "2026-12-09T09:00:00.000Z",
              note: "Note 101",
              mine: true,
            },
            {
              id: "100",
              author: { id: "acc-1", label: "Ann" },
              timeSpent: "1h",
              seconds: 3600,
              startedAt: "2026-12-08T09:00:00.000Z",
              note: "Note 100",
              mine: false,
            },
          ],
          logsTruncated: false,
          people: [
            { person: { id: "acc-1", label: "Ann" }, seconds: 3600, logs: 1, mine: false },
            { person: { id: "me-1", label: "Me" }, seconds: 3600, logs: 1, mine: true },
          ],
        });
        const issueRead = fake.seen.find((seen) => seen.path === "/rest/api/3/issue/PROJ-4");
        assert.include(issueRead?.query.fields ?? "", "timetracking");
        // The issue's own field held every log, so the work log endpoint is not read.
        assert.isFalse(fake.seen.some((seen) => seen.path.endsWith("/worklog")));
      }),
    );

    /** The work log endpoint over `all`, oldest first, paged as Jira pages it, capped at `cap`. */
    const paged =
      (all: ReadonlyArray<ReturnType<typeof worklog>>, cap = Infinity) =>
      (seen: { readonly query: Record<string, string> }) => {
        const startAt = Number(seen.query.startAt);
        const size = Math.min(Number(seen.query.maxResults), cap);
        return { startAt, total: all.length, worklogs: all.slice(startAt, startAt + size) };
      };
    const readingPaged = (
      fields: Record<string, unknown>,
      page: (seen: { readonly query: Record<string, string> }) => unknown,
    ) =>
      fakeJira((seen) => {
        if (seen.path.endsWith("/comment")) return { body: { comments: [] } };
        if (seen.path === "/rest/api/3/search/jql") return { body: { issues: [] } };
        if (seen.path === "/rest/api/3/myself") return { body: { accountId: "me-1" } };
        if (seen.path.endsWith("/worklog")) return { body: page(seen) };
        return { body: issueJson("PROJ-4", fields) };
      });
    /** `count` logs, oldest first, a day apart, each by the next of `authors` in turn. */
    const logsBy = (count: number, authors: ReadonlyArray<string>) =>
      Array.from({ length: count }, (_, index) => ({
        ...worklog(
          String(1000 + index),
          DateTime.formatIso(
            DateTime.makeUnsafe(Date.UTC(2026, 0, 1) + index * 86_400_000),
          ).replace("Z", "+0000"),
          authors[index % authors.length]!,
          "15m",
        ),
        author: {
          accountId: authors[index % authors.length]!,
          displayName: `Person ${authors[index % authors.length]!}`,
        },
        timeSpentSeconds: 900 * (1 + (index % authors.length)),
      }));

    it.effect("totals every log per person while it lists only the latest twenty", () =>
      Effect.gen(function* () {
        const all = logsBy(30, ["acc-1", "acc-2", "me-1"]);
        const fake = readingPaged(
          { ...tracked, worklog: { startAt: 0, total: 30, worklogs: all.slice(0, 20) } },
          paged(all),
        );
        const adapter = yield* adapterWith(fake);
        const read = yield* adapter.get(runtime(), WorkItemId.make("PROJ-4"));
        const logsRead = fake.seen.filter((seen) => seen.path.endsWith("/worklog"));
        // The issue's field held the first twenty, so the rest are read from there on.
        assert.deepStrictEqual(
          logsRead.map((seen) => seen.query),
          [{ startAt: "20", maxResults: "1000" }],
        );
        assert.strictEqual(read.time?.logs.length, 20);
        assert.strictEqual(read.time?.logs[0]?.id, "1029");
        assert.isTrue(read.time?.logsTruncated);
        assert.deepStrictEqual(read.time?.people, [
          { person: { id: "me-1", label: "Person me-1" }, seconds: 27_000, logs: 10, mine: true },
          {
            person: { id: "acc-2", label: "Person acc-2" },
            seconds: 18_000,
            logs: 10,
            mine: false,
          },
          { person: { id: "acc-1", label: "Person acc-1" }, seconds: 9_000, logs: 10, mine: false },
        ]);
        const people = read.time?.people ?? [];
        assert.strictEqual(
          people.reduce((sum, person) => sum + person.logs, 0),
          30,
        );
        assert.strictEqual(
          people.reduce((sum, person) => sum + person.seconds, 0),
          all.reduce((sum, log) => sum + log.timeSpentSeconds, 0),
        );
        assert.notProperty(read.time, "peopleLatest");
      }),
    );

    it.effect("reads every page of a site that pages below the size asked for", () =>
      Effect.gen(function* () {
        const all = logsBy(45, ["acc-1", "me-1"]);
        const fake = readingPaged({ ...tracked }, paged(all, 20));
        const adapter = yield* adapterWith(fake);
        const read = yield* adapter.get(runtime(), WorkItemId.make("PROJ-4"));
        const logsRead = fake.seen.filter((seen) => seen.path.endsWith("/worklog"));
        assert.deepStrictEqual(
          logsRead.map((seen) => seen.query.startAt),
          ["0", "20", "40"],
        );
        assert.strictEqual(read.time?.logs[0]?.id, "1044");
        assert.deepStrictEqual(
          read.time?.people?.map((person) => person.logs),
          [22, 23],
        );
        assert.notProperty(read.time, "peopleLatest");
      }),
    );

    it.effect("reads the newest logs when ten small pages cannot reach them all", () =>
      Effect.gen(function* () {
        const all = logsBy(300, ["acc-1", "me-1"]);
        const fake = readingPaged(
          { ...tracked, worklog: { startAt: 0, total: 300, worklogs: all.slice(0, 20) } },
          paged(all, 20),
        );
        const adapter = yield* adapterWith(fake);
        const read = yield* adapter.get(runtime(), WorkItemId.make("PROJ-4"));
        const logsRead = fake.seen.filter((seen) => seen.path.endsWith("/worklog"));
        // The first page shows the site's page size; the nine left read the newest 180.
        assert.deepStrictEqual(
          logsRead.map((seen) => seen.query.startAt),
          ["20", "120", "140", "160", "180", "200", "220", "240", "260", "280"],
        );
        assert.deepStrictEqual(
          read.time?.logs.map((log) => log.id),
          Array.from({ length: 20 }, (_, index) => String(1299 - index)),
        );
        assert.strictEqual(read.time?.peopleLatest, 180);
        assert.strictEqual(
          read.time?.people?.reduce((sum, person) => sum + person.logs, 0),
          180,
        );
      }),
    );

    it.effect("totals only the latest thousand logs and says so, past that many", () =>
      Effect.gen(function* () {
        const all = logsBy(1500, ["acc-1"]);
        const fake = readingPaged(
          { ...tracked, worklog: { startAt: 0, total: 1500, worklogs: all.slice(0, 20) } },
          paged(all),
        );
        const adapter = yield* adapterWith(fake);
        const read = yield* adapter.get(runtime(), WorkItemId.make("PROJ-4"));
        const logsRead = fake.seen.filter((seen) => seen.path.endsWith("/worklog"));
        assert.deepStrictEqual(
          logsRead.map((seen) => seen.query),
          [{ startAt: "500", maxResults: "1000" }],
        );
        assert.strictEqual(read.time?.logs[0]?.id, "2499");
        assert.strictEqual(read.time?.people?.[0]?.logs, 1000);
        assert.strictEqual(read.time?.peopleLatest, 1000);
      }),
    );

    it.effect("reads no time for an issue whose project does not track it", () =>
      Effect.gen(function* () {
        const fake = reading({});
        const adapter = yield* adapterWith(fake);
        const read = yield* adapter.get(runtime(), WorkItemId.make("PROJ-4"));
        assert.notProperty(read, "time");
        assert.isFalse(
          fake.seen.some(
            (seen) => seen.path.endsWith("/worklog") || seen.path === "/rest/api/3/myself",
          ),
        );
      }),
    );

    const writing = (fields: Record<string, unknown> = {}) =>
      fakeJira((seen) => {
        if (seen.method === "POST" && seen.path.endsWith("/worklog"))
          return { body: { id: "300" } };
        if (seen.method === "DELETE" || seen.method === "PUT") return { status: 204 };
        return { body: issueJson("PROJ-4", fields) };
      });
    const logWrites = (fake: ReturnType<typeof writing>) =>
      fake.seen
        .filter((seen) => seen.method !== "GET")
        .map((seen) => [seen.method, seen.path, seen.query]);
    const logAndUndo = (fake: ReturnType<typeof writing>, remainingBefore: string | null) =>
      Effect.gen(function* () {
        const adapter = yield* adapterWith(fake);
        const { logId } = yield* adapter.logTime!(runtime(), WorkItemId.make("PROJ-4"), {
          duration: "15m",
          startedAt: "2026-12-10T14:00:00.000Z",
          note: "",
        });
        yield* adapter.deleteTimeLog!(runtime(), WorkItemId.make("PROJ-4"), logId, remainingBefore);
      });

    it.effect("logs and undoes on an issue with no estimate leaving it none", () =>
      Effect.gen(function* () {
        const fake = writing({ timetracking: {} });
        yield* logAndUndo(fake, null);
        assert.deepStrictEqual(logWrites(fake), [
          ["POST", "/rest/api/3/issue/PROJ-4/worklog", { adjustEstimate: "leave" }],
          ["DELETE", "/rest/api/3/issue/PROJ-4/worklog/300", { adjustEstimate: "leave" }],
        ]);
      }),
    );

    it.effect("logs against the remaining estimate and undoes back to what it was", () =>
      Effect.gen(function* () {
        const fake = writing({
          timetracking: { remainingEstimate: "4h", remainingEstimateSeconds: 14_400 },
        });
        yield* logAndUndo(fake, "4h");
        assert.deepStrictEqual(logWrites(fake), [
          ["POST", "/rest/api/3/issue/PROJ-4/worklog", {}],
          [
            "DELETE",
            "/rest/api/3/issue/PROJ-4/worklog/300",
            { adjustEstimate: "new", newEstimate: "4h" },
          ],
        ]);
      }),
    );

    it.effect("gives a deleted log's time back only to an issue with an estimate", () =>
      Effect.gen(function* () {
        const estimated = writing(tracked);
        const adapter = yield* adapterWith(estimated);
        yield* adapter.deleteTimeLog!(runtime(), WorkItemId.make("PROJ-4"), "300");
        assert.deepStrictEqual(logWrites(estimated), [
          ["DELETE", "/rest/api/3/issue/PROJ-4/worklog/300", {}],
        ]);

        const unestimated = writing({ timetracking: { timeSpent: "1h" } });
        const other = yield* adapterWith(unestimated);
        yield* other.deleteTimeLog!(runtime(), WorkItemId.make("PROJ-4"), "300");
        assert.deepStrictEqual(logWrites(unestimated), [
          ["DELETE", "/rest/api/3/issue/PROJ-4/worklog/300", { adjustEstimate: "leave" }],
        ]);
      }),
    );

    it.effect("logs the duration, start and note to the issue's work log", () =>
      Effect.gen(function* () {
        const fake = writing();
        const adapter = yield* adapterWith(fake);
        const logged = yield* adapter.logTime!(runtime(), WorkItemId.make("PROJ-4"), {
          duration: " 1h 30m ",
          startedAt: "2026-12-10T14:00:00.000Z",
          note: "Pairing on login",
        });
        assert.deepStrictEqual(logged, { logId: "300" });
        const posted = fake.seen.find((seen) => seen.method === "POST");
        assert.strictEqual(posted?.path, "/rest/api/3/issue/PROJ-4/worklog");
        assert.deepStrictEqual(posted?.body, {
          timeSpent: "1h 30m",
          started: "2026-12-10T14:00:00.000+0000",
          comment: {
            type: "doc",
            version: 1,
            content: [{ type: "paragraph", content: [{ type: "text", text: "Pairing on login" }] }],
          },
        });
      }),
    );

    it.effect("updates the log named and returns the totals Jira reads after it", () =>
      Effect.gen(function* () {
        let updated = false;
        const fake = fakeJira((seen) => {
          if (seen.method === "PUT") {
            updated = true;
            return { body: { id: "300" } };
          }
          return {
            body: issueJson(
              "PROJ-4",
              updated
                ? {
                    timetracking: {
                      originalEstimate: "1d",
                      remainingEstimate: "4h 45m",
                      timeSpent: "3h 15m",
                      originalEstimateSeconds: 28_800,
                      remainingEstimateSeconds: 17_100,
                      timeSpentSeconds: 11_700,
                    },
                  }
                : tracked,
            ),
          };
        });
        const adapter = yield* adapterWith(fake);
        const totals = yield* adapter.updateTimeLog!(runtime(), WorkItemId.make("PROJ-4"), "300", {
          duration: " 45m ",
          startedAt: "2026-12-10T14:00:00.000Z",
          note: "Pairing on login",
        });
        const put = fake.seen.filter((seen) => seen.method !== "GET");
        assert.deepStrictEqual(
          put.map((seen) => [seen.method, seen.path, seen.query, seen.body]),
          [
            [
              "PUT",
              "/rest/api/3/issue/PROJ-4/worklog/300",
              {},
              {
                timeSpent: "45m",
                started: "2026-12-10T14:00:00.000+0000",
                comment: {
                  type: "doc",
                  version: 1,
                  content: [
                    { type: "paragraph", content: [{ type: "text", text: "Pairing on login" }] },
                  ],
                },
              },
            ],
          ],
        );
        assert.deepStrictEqual(totals, {
          originalEstimate: "1d",
          originalEstimateSeconds: 28_800,
          timeSpent: "3h 15m",
          timeSpentSeconds: 11_700,
          remaining: "4h 45m",
          remainingSeconds: 17_100,
        });
      }),
    );

    it.effect("clears a log's note and leaves the remaining estimate of an unestimated issue", () =>
      Effect.gen(function* () {
        const fake = writing({ timetracking: { timeSpent: "1h", timeSpentSeconds: 3_600 } });
        const adapter = yield* adapterWith(fake);
        const totals = yield* adapter.updateTimeLog!(runtime(), WorkItemId.make("PROJ-4"), "300", {
          duration: "1h",
          startedAt: "2026-12-10T14:00:00.000Z",
          note: "  ",
        });
        const put = fake.seen.find((seen) => seen.method === "PUT");
        assert.deepStrictEqual(put?.query, { adjustEstimate: "leave" });
        assert.deepStrictEqual((put?.body as { comment?: unknown } | undefined)?.comment, {
          type: "doc",
          version: 1,
          content: [],
        });
        assert.strictEqual(totals.timeSpentSeconds, 3_600);
        assert.isNull(totals.remaining);
      }),
    );

    it.effect("deletes exactly the log named, and edits the estimate keeping the remaining", () =>
      Effect.gen(function* () {
        const fake = writing();
        const adapter = yield* adapterWith(fake);
        yield* adapter.deleteTimeLog!(runtime(), WorkItemId.make("PROJ-4"), "300");
        yield* adapter.setEstimate!(runtime(), WorkItemId.make("PROJ-4"), "2d");
        yield* adapter.setEstimate!(runtime(), WorkItemId.make("PROJ-4"), null);
        const writes = fake.seen.filter((seen) => seen.method !== "GET");
        assert.deepStrictEqual(
          writes.map((seen) => [seen.method, seen.path, seen.body]),
          [
            ["DELETE", "/rest/api/3/issue/PROJ-4/worklog/300", undefined],
            [
              "PUT",
              "/rest/api/3/issue/PROJ-4",
              { update: { timetracking: [{ edit: { originalEstimate: "2d" } }] } },
            ],
            [
              "PUT",
              "/rest/api/3/issue/PROJ-4",
              { update: { timetracking: [{ edit: { originalEstimate: "" } }] } },
            ],
          ],
        );
      }),
    );

    it.effect("sets the remaining estimate with the original and returns the totals after it", () =>
      Effect.gen(function* () {
        let edited = false;
        const fake = fakeJira((seen) => {
          if (seen.method === "PUT") {
            edited = true;
            return { status: 204 };
          }
          return {
            body: issueJson("PROJ-4", {
              timetracking: edited
                ? {
                    originalEstimate: "1d",
                    remainingEstimate: "2h",
                    timeSpent: "3h",
                    originalEstimateSeconds: 28_800,
                    remainingEstimateSeconds: 7_200,
                    timeSpentSeconds: 10_800,
                  }
                : { originalEstimate: "1d", remainingEstimate: "4h", timeSpent: "3h" },
            }),
          };
        });
        const adapter = yield* adapterWith(fake);
        const totals = yield* adapter.setEstimate!(
          runtime(),
          WorkItemId.make("PROJ-4"),
          "1d",
          " 2h ",
        );
        yield* adapter.setEstimate!(runtime(), WorkItemId.make("PROJ-4"), "1d", null);
        assert.deepStrictEqual(
          fake.seen.filter((seen) => seen.method === "PUT").map((seen) => seen.body),
          [
            {
              update: {
                timetracking: [{ edit: { originalEstimate: "1d", remainingEstimate: "2h" } }],
              },
            },
            {
              update: {
                timetracking: [{ edit: { originalEstimate: "1d", remainingEstimate: "" } }],
              },
            },
          ],
        );
        assert.deepStrictEqual(totals, {
          originalEstimate: "1d",
          originalEstimateSeconds: 28_800,
          timeSpent: "3h",
          timeSpentSeconds: 10_800,
          remaining: "2h",
          remainingSeconds: 7_200,
        });
      }),
    );
  });
});
