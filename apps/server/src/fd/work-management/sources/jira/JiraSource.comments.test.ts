import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import type { WorkActor } from "../../authority.ts";
import type { WorkSourceRuntime } from "../WorkSourceAdapter.ts";
import * as JiraSource from "./JiraSource.ts";

const runtime: WorkSourceRuntime = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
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
const actor: WorkActor = { id: "session:test", grants: [], label: "Artem" };
const issue = WorkItemId.make("PROJ-4");
const COMMENTS = "/rest/api/3/issue/PROJ-4/comment";

const adf = (text: string) => ({
  type: "doc",
  version: 1,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

interface CommentJson {
  readonly id: string;
  readonly author: { readonly accountId: string; readonly displayName: string };
  readonly body: unknown;
  readonly created: string;
  readonly updated: string;
}

const comment = (n: number, overrides: Partial<CommentJson> = {}): CommentJson => ({
  id: `c${n}`,
  author: { accountId: "other-1", displayName: "Ann" },
  body: adf(`Comment ${n}.`),
  created: "2026-10-20T10:00:00.000+0000",
  updated: "2026-10-20T10:00:00.000+0000",
  ...overrides,
});

const issueJson = {
  id: "10004",
  key: "PROJ-4",
  fields: {
    summary: "Fix login",
    status: { id: "3", name: "In Review", statusCategory: { key: "indeterminate" } },
    resolution: null,
    assignee: null,
    priority: null,
    parent: null,
    updated: "2026-10-20T10:00:00.000+0000",
    created: "2026-10-01T08:00:00.000+0200",
    labels: [],
    issuelinks: [],
    description: null,
  },
};

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly body: unknown;
}

const decoder = new TextDecoder();

/** A Jira issue whose comments, oldest first, are `comments`, signed in as `me-1`. */
const fakeJira = (comments: Array<CommentJson>) => {
  const seen: Array<Seen> = [];
  const answer = (entry: Seen): { readonly status?: number; readonly body?: unknown } => {
    if (entry.path.endsWith("/myself")) return { body: { accountId: "me-1" } };
    if (entry.path === COMMENTS && entry.method === "POST") return { body: { id: "c-new" } };
    if (entry.path === COMMENTS) {
      const startAt = Number(entry.query.startAt ?? "0");
      const page = comments.toReversed().slice(startAt, startAt + Number(entry.query.maxResults));
      return { body: { startAt, total: comments.length, comments: page } };
    }
    const single = entry.path.startsWith(`${COMMENTS}/`)
      ? entry.path.slice(COMMENTS.length + 1)
      : undefined;
    if (single !== undefined) {
      const index = comments.findIndex((each) => each.id === single);
      if (index === -1) return { status: 404, body: { errorMessages: ["No comment."] } };
      if (entry.method === "DELETE") {
        comments.splice(index, 1);
        return { status: 204 };
      }
      if (entry.method === "PUT") {
        const edited = {
          ...comments[index]!,
          body: (entry.body as { readonly body: unknown }).body,
          updated: "2026-10-21T09:00:00.000+0000",
        };
        comments[index] = edited;
        return { body: edited };
      }
      return { body: comments[index] };
    }
    if (entry.path.includes("/search")) return { body: { issues: [] } };
    return { body: issueJson };
  };
  const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      const entry: Seen = {
        method: request.method,
        path: url.pathname,
        query: Object.fromEntries(
          [...request.urlParams].map(([name, value]) => [name, String(value)]),
        ),
        body:
          request.body._tag === "Uint8Array"
            ? (JSON.parse(decoder.decode(request.body.body)) as unknown)
            : undefined,
      };
      seen.push(entry);
      const result = answer(entry);
      return HttpClientResponse.fromWeb(
        request,
        new Response(result.body === undefined ? null : JSON.stringify(result.body), {
          status: result.status ?? 200,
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

const adapterWith = (fake: ReturnType<typeof fakeJira>) =>
  JiraSource.make({ readRetries: 0, issueWriteSpacingMs: 0 }).pipe(Effect.provide(fake.layer));

const sixty = () =>
  Array.from({ length: 60 }, (_, index) => {
    const n = index + 1;
    if (n === 60) {
      return comment(n, {
        author: { accountId: "me-1", displayName: "Me" },
        updated: "2026-10-20T11:00:00.000+0000",
      });
    }
    if (n === 59) {
      return comment(n, {
        author: { accountId: "me-1", displayName: "Me" },
        body: { type: "doc", content: [{ type: "table", content: [] }] },
      });
    }
    return comment(n);
  });

describe("JiraSource comments", () => {
  it.effect(
    "marks the account's own, edited and partly shown comments, and where older ones start",
    () =>
      Effect.gen(function* () {
        const adapter = yield* adapterWith(fakeJira(sixty()));
        const detail = yield* adapter.get(runtime, issue);
        assert.strictEqual(detail.comments.length, 50);
        assert.strictEqual(detail.comments[0]?.id, "c11");
        assert.isTrue(detail.commentsTruncated);
        assert.strictEqual(detail.commentsCursor, "50");
        const byId = new Map(detail.comments.map((each) => [each.id, each]));
        assert.deepInclude(byId.get("c60"), { mine: true, edited: true });
        assert.isUndefined(byId.get("c60")?.partial);
        assert.deepInclude(byId.get("c59"), { mine: true, partial: true });
        assert.isUndefined(byId.get("c59")?.edited);
        assert.isUndefined(byId.get("c58")?.mine);
      }),
  );

  it.effect("names no cursor when every comment is shown", () =>
    Effect.gen(function* () {
      const adapter = yield* adapterWith(fakeJira([comment(1), comment(2)]));
      const detail = yield* adapter.get(runtime, issue);
      assert.isFalse(detail.commentsTruncated);
      assert.isUndefined(detail.commentsCursor);
    }),
  );

  it.effect("loads the page before the oldest shown, oldest first", () =>
    Effect.gen(function* () {
      const fake = fakeJira(sixty());
      const adapter = yield* adapterWith(fake);
      const page = yield* adapter.commentsPage!(runtime, issue, "50");
      assert.deepStrictEqual(
        page.comments.map((each) => each.id),
        Array.from({ length: 10 }, (_, index) => `c${index + 1}`),
      );
      assert.isUndefined(page.cursor);
      const read = fake.seen.find((entry) => entry.path === COMMENTS);
      assert.deepInclude(read?.query, { startAt: "50", orderBy: "-created" });

      const refused = yield* Effect.flip(adapter.commentsPage!(runtime, issue, "next"));
      assert.strictEqual(refused._tag, "WorkInvalid");
    }),
  );

  it.effect("edits a comment's text as a document and deletes a comment", () =>
    Effect.gen(function* () {
      const comments = sixty();
      const fake = fakeJira(comments);
      const adapter = yield* adapterWith(fake);
      const before = yield* adapter.readComment!(runtime, issue, "c60");
      assert.isTrue(before.mine);

      yield* adapter.editComment!(runtime, issue, "c60", "Shipped **today**.");
      const put = fake.seen.find((entry) => entry.method === "PUT")!;
      assert.strictEqual(put.path, `${COMMENTS}/c60`);
      assert.deepStrictEqual((put.body as { readonly body: unknown }).body, {
        type: "doc",
        version: 1,
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Shipped " },
              { type: "text", text: "today", marks: [{ type: "strong" }] },
              { type: "text", text: "." },
            ],
          },
        ],
      });
      const after = yield* adapter.readComment!(runtime, issue, "c60");
      assert.strictEqual(after.body, "Shipped **today**.");
      assert.isTrue(after.edited);

      yield* adapter.deleteComment!(runtime, issue, "c60");
      assert.isTrue(
        fake.seen.some((entry) => entry.method === "DELETE" && entry.path === `${COMMENTS}/c60`),
      );
      assert.isFalse(comments.some((each) => each.id === "c60"));
    }),
  );

  it.effect("posts a chosen mention as a mention of that account", () =>
    Effect.gen(function* () {
      const fake = fakeJira([]);
      const adapter = yield* adapterWith(fake);
      yield* adapter.comment(runtime, issue, "Over to @Bo Chen.", actor, [
        { id: "acc-bo", label: "Bo Chen" },
      ]);
      const post = fake.seen.find((entry) => entry.method === "POST" && entry.path === COMMENTS)!;
      assert.deepStrictEqual((post.body as { readonly body: unknown }).body, {
        type: "doc",
        version: 1,
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Over to " },
              { type: "mention", attrs: { id: "acc-bo", text: "@Bo Chen" } },
              { type: "text", text: "." },
            ],
          },
        ],
      });
    }),
  );

  it.effect("reads a comment holding a mention with the name, editable, and keeps it on edit", () =>
    Effect.gen(function* () {
      const fake = fakeJira([
        comment(1, {
          author: { accountId: "me-1", displayName: "Me" },
          body: {
            type: "doc",
            version: 1,
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "Thanks " },
                  { type: "mention", attrs: { id: "acc-bo", text: "@Bo Chen", accessLevel: "" } },
                ],
              },
            ],
          },
        }),
      ]);
      const adapter = yield* adapterWith(fake);
      const read = yield* adapter.readComment!(runtime, issue, "c1");
      assert.strictEqual(read.body, "Thanks @Bo Chen");
      assert.isUndefined(read.partial);
      assert.deepStrictEqual(read.mentions, [{ id: "acc-bo", label: "Bo Chen" }]);

      yield* adapter.editComment!(runtime, issue, "c1", "Thanks a lot @Bo Chen", read.mentions);
      const put = fake.seen.find((entry) => entry.method === "PUT")!;
      assert.deepInclude(
        (put.body as { readonly body: { readonly content: ReadonlyArray<{ content: unknown }> } })
          .body.content[0],
        {
          content: [
            { type: "text", text: "Thanks a lot " },
            { type: "mention", attrs: { id: "acc-bo", text: "@Bo Chen" } },
          ],
        },
      );
    }),
  );
});
