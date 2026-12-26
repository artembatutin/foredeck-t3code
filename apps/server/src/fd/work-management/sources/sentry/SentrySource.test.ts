import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { BODY_MAX_CHARS } from "../../model/bounds.ts";
import { workItemContentFingerprint } from "../../model/scope.ts";
import { owner } from "../../testkit/fakes.ts";
import type { WorkSourceRuntime } from "../WorkSourceAdapter.ts";
import { renderEventBody } from "./eventBody.ts";
import * as SentrySource from "./SentrySource.ts";

const TOKEN = "sntryu_test-token";
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const ORG = "/api/0/organizations/acme";
const ISSUE = `${ORG}/issues/4001/`;

const config = {
  kind: "sentry",
  baseUrl: "https://sentry.io",
  organization: "acme",
  projects: ["web"],
  query: "is:unresolved",
  environment: "production",
  stripPathPrefix: "/srv/app/",
} as const;

const runtime = (overrides: Partial<WorkSourceRuntime> = {}): WorkSourceRuntime => ({
  sourceId,
  projectId: ProjectId.make("p"),
  kind: "sentry",
  identity: "sentry.io/acme/web",
  config,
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
  readonly query: URLSearchParams;
  readonly body: unknown;
  readonly authorization: string | undefined;
}

const issueJson = (overrides: Record<string, unknown> = {}) => ({
  id: "4001",
  shortId: "WEB-1A2",
  title: "TypeError: Cannot read properties of undefined (reading 'id')",
  culprit: "checkout/submit in handleSubmit",
  level: "error",
  status: "unresolved",
  substatus: "ongoing",
  priority: "high",
  count: "1234",
  userCount: 56,
  firstSeen: "2026-10-01T08:00:00.123456Z",
  lastSeen: "2026-10-20T10:00:00Z",
  assignedTo: { type: "user", id: "7", name: "ann@acme.test", email: "ann@acme.test" },
  permalink: "https://acme.sentry.io/issues/4001/",
  project: { id: "11", slug: "web" },
  ...overrides,
});

const frame = (filename: string, lineNo: number, fn: string, inApp: boolean) => ({
  filename,
  absPath: filename,
  function: fn,
  lineNo,
  colNo: 3,
  inApp,
  vars: { session: "sess-SECRET", email: "frame-vars@acme.test" },
});

/** A browser event as Sentry returns it, with the personal data such an event carries. */
const eventJson = (breadcrumbs = 25) => ({
  eventID: "9f1c",
  release: { version: "web@1.4.2" },
  user: { id: "42", email: "jane.doe@customer.example", ip_address: "203.0.113.7" },
  tags: [
    { key: "environment", value: "production" },
    { key: "browser", value: "Chrome 130.0.0.0" },
    { key: "transaction", value: "/checkout" },
    { key: "user", value: "email:jane.doe@customer.example" },
    { key: "server_name", value: "ip-10-0-0-12" },
  ],
  contexts: { device: { ip: "198.51.100.23" } },
  entries: [
    {
      type: "exception",
      data: {
        values: [
          {
            type: "ValidationError",
            value: "cart for jane.doe@customer.example from 203.0.113.7 is empty",
            stacktrace: { frames: [frame("/srv/app/src/cart/validate.ts", 9, "validate", true)] },
          },
          {
            type: "TypeError",
            value: "Cannot read properties of undefined (reading 'id')",
            mechanism: { type: "onunhandledrejection", handled: false },
            stacktrace: {
              frames: [
                frame("node_modules/react-dom/index.js", 120, "dispatch", false),
                frame("/srv/app/src/checkout/form.tsx", 88, "onSubmit", true),
                frame("/srv/app/src/checkout/submit.ts", 42, "handleSubmit", true),
              ],
            },
          },
        ],
      },
    },
    {
      type: "breadcrumbs",
      data: {
        values: Array.from({ length: breadcrumbs }, (_, index) => ({
          timestamp: `2026-10-20T09:59:${String(index).padStart(2, "0")}Z`,
          category: index === breadcrumbs - 1 ? "fetch" : "ui.click",
          level: "info",
          message: index === breadcrumbs - 1 ? null : `click ${index} by 2001:db8::7334`,
          data:
            index === breadcrumbs - 1
              ? {
                  url: "https://api.acme.test/cart?token=QUERY-SECRET&email=q@acme.test",
                  method: "POST",
                  status_code: 500,
                  request_body: "card=4111-BODY-SECRET",
                }
              : null,
        })),
      },
    },
    {
      type: "request",
      data: {
        url: "https://shop.acme.test/checkout",
        method: "POST",
        headers: [
          ["Authorization", "Bearer HEADER-SECRET"],
          ["X-Forwarded-For", "192.0.2.44"],
        ],
        cookies: [["session", "COOKIE-SECRET"]],
        data: { card: "4111-BODY-SECRET", email: "body@acme.test" },
      },
    },
  ],
});

const decoder = new TextDecoder();

/** A fake Sentry: answers come from a handler that sees each request. */
const fakeSentry = (answer: (seen: Seen) => Answer) => {
  const seen: Array<Seen> = [];
  const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      for (const [name, value] of request.urlParams) {
        if (typeof value === "string") url.searchParams.append(name, value);
      }
      const entry: Seen = {
        method: request.method,
        path: url.pathname,
        query: url.searchParams,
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

const adapterWith = (fake: ReturnType<typeof fakeSentry>) =>
  SentrySource.make({ readRetries: 0 }).pipe(Effect.provide(fake.layer));

/** One issue with its short ID lookup, latest event and notes. */
const issueRoutes =
  (routes: {
    readonly issue?: () => unknown;
    readonly event?: unknown;
    readonly notes?: (seen: Seen) => Answer;
    readonly put?: (seen: Seen) => Answer;
  }) =>
  (seen: Seen): Answer => {
    if (seen.path === `${ORG}/shortids/WEB-1A2/`) return { body: { groupId: "4001" } };
    if (seen.path === ISSUE && seen.method === "PUT") return routes.put?.(seen) ?? { body: {} };
    if (seen.path === ISSUE) return { body: routes.issue?.() ?? issueJson() };
    if (seen.path === `${ISSUE}events/latest/`) {
      return routes.event === undefined ? { status: 404 } : { body: routes.event };
    }
    if (seen.path === `${ISSUE}comments/`) {
      return seen.method === "POST"
        ? { body: { id: "n9" } }
        : (routes.notes?.(seen) ?? { body: [] });
    }
    return { status: 404 };
  };

const link = (cursor: string, results: boolean) =>
  `<https://sentry.io${ORG}/issues/?cursor=0:0:1>; rel="previous"; results="false"; cursor="0:0:1", ` +
  `<https://elsewhere.example/?cursor=${cursor}>; rel="next"; results="${results}"; cursor="${cursor}"`;

describe("SentrySource", () => {
  it.effect("names no list filter, so a list narrowed by type is refused before it is read", () =>
    Effect.gen(function* () {
      const adapter = yield* adapterWith(fakeSentry(() => ({ status: 500 })));
      assert.notInclude(adapter.capabilities.filters ?? [], "type");
    }),
  );

  it.effect("lists issues page by page with the Link header's cursor", () =>
    Effect.gen(function* () {
      const fake = fakeSentry((seen) => {
        if (seen.path === "/api/0/projects/acme/web/") return { body: { id: "11", slug: "web" } };
        const cursor = seen.query.get("cursor");
        return cursor === null
          ? { body: [issueJson()], headers: { link: link("0:100:0", true) } }
          : {
              body: [issueJson({ id: "4002", shortId: "web-1a3", assignedTo: null })],
              headers: { link: link("0:200:0", false) },
            };
      });
      const adapter = yield* adapterWith(fake);
      const first = yield* adapter.list(runtime(), { sourceId, limit: 100, assignee: "me" });
      assert.strictEqual(first.nextCursor, "0:100:0");
      assert.deepStrictEqual(first.items, [
        {
          ref: { sourceId, itemId: WorkItemId.make("WEB-1A2") },
          kind: "sentry",
          key: "WEB-1A2",
          title: "TypeError: Cannot read properties of undefined (reading 'id')",
          status: "todo",
          nativeStatus: { id: "unresolved", name: "Unresolved" },
          blocked: false,
          priority: "high",
          labels: [],
          // Sentry names a member without a name by their address, which stays there.
          assignee: { id: "user:7", label: "ann" },
          parent: null,
          blockedBy: [],
          url: "https://acme.sentry.io/issues/4001/",
          nativeId: "4001",
          updatedAt: "2026-10-20T10:00:00.000Z",
          createdAt: "2026-10-01T08:00:00.123Z",
          revision: "unresolved/ongoing/user:7",
          invalid: null,
          sentry: {
            culprit: "checkout/submit in handleSubmit",
            level: "error",
            events: 1234,
            users: 56,
            firstSeen: "2026-10-01T08:00:00.123Z",
          },
        },
      ]);
      const second = yield* adapter.list(runtime(), {
        sourceId,
        limit: 100,
        cursor: first.nextCursor!,
      });
      assert.deepStrictEqual(
        second.items.map((item) => item.key),
        ["WEB-1A3"],
      );
      // A next link without results ends the list; its URL is never followed.
      assert.isNull(second.nextCursor);

      const [project, page, next] = fake.seen;
      assert.strictEqual(project?.path, "/api/0/projects/acme/web/");
      assert.strictEqual(page?.path, `${ORG}/issues/`);
      assert.strictEqual(page?.authorization, `Bearer ${TOKEN}`);
      assert.deepStrictEqual(
        ["project", "query", "environment", "limit", "cursor"].map((name) => page?.query.get(name)),
        ["11", "is:unresolved assigned:me", "production", "100", null],
      );
      assert.strictEqual(next?.query.get("cursor"), "0:100:0");
      // The project's id is asked for once.
      assert.strictEqual(fake.seen.length, 3);
    }),
  );

  it.effect("searches the statuses a list asks for in place of the configured ones", () =>
    Effect.gen(function* () {
      const fake = fakeSentry((seen) =>
        seen.path === "/api/0/projects/acme/web/"
          ? { body: { id: "11", slug: "web" } }
          : {
              body: [
                issueJson(),
                issueJson({ id: "4002", shortId: "WEB-1A3", status: "resolved" }),
                issueJson({ id: "4003", shortId: "WEB-1A4", status: "ignored" }),
              ],
              headers: { link: link("0:100:0", true) },
            },
      );
      const adapter = yield* adapterWith(fake);
      const list = (
        statuses: ReadonlyArray<"todo" | "in_progress" | "done" | "cancelled" | "unknown">,
      ) => adapter.list(runtime(), { sourceId, limit: 50, statuses, search: "checkout" });

      yield* list(["done"]);
      assert.strictEqual(fake.seen.at(-1)?.query.get("query"), "is:resolved checkout");
      // Sentry cannot search a status this build does not know, so the open read keeps its term.
      yield* list(["todo", "in_progress", "unknown"]);
      assert.strictEqual(fake.seen.at(-1)?.query.get("query"), "is:unresolved checkout");
      // Sentry searches one status; several are read whole and filtered, keeping the cursor.
      const closed = yield* list(["done", "cancelled"]);
      assert.strictEqual(fake.seen.at(-1)?.query.get("query"), "checkout");
      assert.deepStrictEqual(
        closed.items.map((item) => [item.key, item.status]),
        [
          ["WEB-1A3", "done"],
          ["WEB-1A4", "cancelled"],
        ],
      );
      assert.strictEqual(closed.nextCursor, "0:100:0");
      // No Sentry issue is in progress or labelled, so neither list asks Sentry anything.
      const requests = fake.seen.length;
      assert.deepStrictEqual((yield* list(["in_progress"])).items, []);
      assert.deepStrictEqual(
        (yield* adapter.list(runtime(), { sourceId, limit: 50, labels: ["auto"] })).items,
        [],
      );
      assert.strictEqual(fake.seen.length, requests);
    }),
  );

  it.effect("builds the body from the latest event without its personal data", () =>
    Effect.gen(function* () {
      const fake = fakeSentry(
        issueRoutes({
          event: eventJson(),
          notes: () => ({
            body: [
              {
                id: "n2",
                data: { text: "Second" },
                user: null,
                dateCreated: "2026-10-20T10:02:00Z",
              },
              {
                id: "n1",
                data: { text: "First" },
                user: { type: "user", id: "7", name: "Ann" },
                dateCreated: "2026-10-20T10:01:00Z",
              },
            ],
          }),
        }),
      );
      const adapter = yield* adapterWith(fake);
      const detail = yield* adapter.get(runtime(), WorkItemId.make("web-1a2"));

      assert.strictEqual(
        detail.body,
        [
          "**TypeError**: Cannot read properties of undefined (reading 'id')",
          "",
          "In-app frames, most recent call first:",
          "- `src/checkout/submit.ts:42` in `handleSubmit`",
          "- `src/checkout/form.tsx:88` in `onSubmit`",
          "",
          "**ValidationError**: cart for [email] from [ip] is empty",
          "",
          "In-app frames, most recent call first:",
          "- `src/cart/validate.ts:9` in `validate`",
          "",
          "- Release: web@1.4.2",
          "- Environment: production",
          "- transaction: /checkout",
          "- browser: Chrome 130.0.0.0",
          "",
          "Breadcrumbs, oldest first:",
          ...Array.from(
            { length: 19 },
            (_, index) =>
              `- 2026-10-20T09:59:${String(index + 5).padStart(2, "0")}.000Z [ui.click] info: click ${index + 5} by [ip]`,
          ),
          "- 2026-10-20T09:59:24.000Z [fetch] info: POST https://api.acme.test/cart → 500",
        ].join("\n"),
      );
      for (const secret of [
        "customer.example",
        "acme.test/cart?",
        "203.0.113.7",
        "198.51.100.23",
        "192.0.2.44",
        "2001:db8",
        "SECRET",
        "Authorization",
        "session",
        "ip-10-0-0-12",
      ]) {
        assert.notInclude(detail.body, secret);
      }
      assert.isFalse(detail.bodyTruncated);
      assert.strictEqual(detail.bodyFidelity, "exact");
      // The event is the latest of the source's environment.
      assert.strictEqual(
        fake.seen.find((seen) => seen.path.endsWith("/events/latest/"))?.query.get("environment"),
        "production",
      );
      // Notes arrive newest first and read oldest first, as every source's comments do.
      assert.deepStrictEqual(
        detail.comments.map((comment) => [comment.id, comment.author?.label ?? null, comment.body]),
        [
          ["n1", "Ann", "First"],
          ["n2", null, "Second"],
        ],
      );
      assert.deepStrictEqual(
        detail.transitions.map((transition) => [transition.id, transition.to]),
        [
          ["resolveInNextRelease", "done"],
          ["resolve", "done"],
          ["ignore", "cancelled"],
        ],
      );
    }),
  );

  it.effect("fingerprints the whole body, so the cut neither moves it nor hides a change", () =>
    Effect.gen(function* () {
      // Each exception renders one long line; together they pass the body's wire limit.
      const long = (last: string) => ({
        entries: [
          {
            type: "exception",
            data: {
              values: [
                { type: "Tail", value: last },
                ...Array.from({ length: 40 }, (_, index) => ({
                  type: `Error${index}`,
                  value: "x".repeat(1_900),
                })),
              ],
            },
          },
        ],
      });
      let event: unknown = long("first ending");
      const adapter = yield* adapterWith(fakeSentry((seen) => issueRoutes({ event })(seen)));
      const read = adapter.get(runtime(), WorkItemId.make("WEB-1A2"));
      const first = yield* read;
      assert.isTrue(first.bodyTruncated);
      assert.strictEqual(first.body.length, BODY_MAX_CHARS);
      const fingerprint = (body: string) =>
        workItemContentFingerprint({
          kind: "sentry",
          title: first.title,
          body,
          bodyTruncated: false,
          bodyFidelity: "exact",
        });
      assert.strictEqual(
        first.scopeFingerprint,
        fingerprint(renderEventBody(long("first ending"))),
      );
      // The same event read again fingerprints the same, cut as it is.
      assert.strictEqual((yield* read).scopeFingerprint, first.scopeFingerprint);

      // A change past the cut leaves the cut body as it was and still moves the fingerprint.
      event = long("second ending");
      const changed = yield* read;
      assert.strictEqual(changed.body, first.body);
      assert.notStrictEqual(changed.scopeFingerprint, first.scopeFingerprint);

      // An issue Sentry kept longer than its events still reads, with a body saying so.
      event = undefined;
      assert.strictEqual((yield* read).body, "Sentry returned no event for this issue.");
    }),
  );

  it.effect.each([
    { status: "done", sent: { status: "resolved", statusDetails: { inNextRelease: true } } },
    { status: "cancelled", sent: { status: "ignored" } },
    { status: "todo", sent: { status: "unresolved" } },
  ] as const)("writes $status to Sentry as $sent.status", ({ status, sent }) =>
    Effect.gen(function* () {
      let current = status === "todo" ? "resolved" : "unresolved";
      const fake = fakeSentry(
        issueRoutes({
          issue: () => issueJson({ status: current }),
          put: (seen) => {
            current = (seen.body as { status: string }).status;
            return { body: {} };
          },
        }),
      );
      const adapter = yield* adapterWith(fake);
      const ref = { sourceId, itemId: WorkItemId.make("WEB-1A2") };
      const updated = yield* adapter.setStatus(runtime(), { ref, status }, owner);
      assert.strictEqual(updated.status, status);
      assert.deepStrictEqual(
        fake.seen.filter((seen) => seen.method === "PUT").map((seen) => [seen.path, seen.body]),
        [[ISSUE, sent]],
      );
    }),
  );

  it.effect("refuses what Sentry cannot hold, a stale write, and resolves without a release", () =>
    Effect.gen(function* () {
      const puts: Array<unknown> = [];
      const fake = fakeSentry(
        issueRoutes({
          put: (seen) => {
            puts.push(seen.body);
            // A project that never had a release has no next one to resolve in.
            return "statusDetails" in (seen.body as object)
              ? { status: 400, body: { statusDetails: { inNextRelease: ["No release data."] } } }
              : { body: {} };
          },
        }),
      );
      const adapter = yield* adapterWith(fake);
      const ref = { sourceId, itemId: WorkItemId.make("WEB-1A2") };

      const unsupported = yield* Effect.flip(
        adapter.setStatus(runtime(), { ref, status: "in_progress" }, owner),
      );
      assert.strictEqual(unsupported._tag, "WorkUnsupported");
      const stale = yield* Effect.flip(
        adapter.setStatus(
          runtime(),
          { ref, status: "done", expectedRevision: "resolved//" },
          owner,
        ),
      );
      assert.strictEqual(stale._tag, "WorkStale");
      const foreign = yield* Effect.flip(
        adapter.setStatus(
          runtime({ config: { ...config, projects: ["api"] } }),
          { ref, status: "done" },
          owner,
        ),
      );
      assert.strictEqual(foreign._tag, "WorkItemNotFound");
      assert.deepStrictEqual(puts, []);

      yield* adapter.setStatus(runtime(), { ref, status: "done" }, owner);
      yield* adapter.setStatus(runtime(), { ref, transitionId: "resolve" }, owner);
      assert.deepStrictEqual(puts, [
        { status: "resolved", statusDetails: { inNextRelease: true } },
        { status: "resolved" },
        { status: "resolved" },
      ]);
    }),
  );

  it.effect("adds a note and finds one through every page of notes", () =>
    Effect.gen(function* () {
      const fake = fakeSentry(
        issueRoutes({
          notes: (seen) =>
            seen.query.get("cursor") === null
              ? {
                  body: [
                    { id: "n3", data: { text: "Newest" }, dateCreated: "2026-10-20T10:03:00Z" },
                  ],
                  headers: { link: link("0:1:0", true) },
                }
              : {
                  body: [
                    {
                      id: "n1",
                      data: { text: "Factory delivery d-1, update 1." },
                      dateCreated: "2026-10-20T10:01:00Z",
                    },
                  ],
                },
        }),
      );
      const adapter = yield* adapterWith(fake);
      const itemId = WorkItemId.make("WEB-1A2");
      assert.deepStrictEqual(yield* adapter.comment(runtime(), itemId, "On it.", owner), {
        commentId: "n9",
      });
      const posted = fake.seen.find((seen) => seen.method === "POST");
      assert.deepStrictEqual(
        [posted?.path, posted?.body],
        [`${ISSUE}comments/`, { text: "On it." }],
      );
      const found = yield* adapter.findComment(runtime(), itemId, "delivery d-1, update 1");
      assert.strictEqual(Option.getOrUndefined(found)?.id, "n1");
      assert.isTrue(Option.isNone(yield* adapter.findComment(runtime(), itemId, "update 2")));
    }),
  );

  it.effect("tests the organization, its projects and the token's scopes", () =>
    Effect.gen(function* () {
      let scopes: ReadonlyArray<string> | null = ["org:read"];
      const fake = fakeSentry((seen) => {
        if (seen.path === "/api/0/") {
          return scopes === null ? { status: 404 } : { body: { auth: { scopes } } };
        }
        if (seen.path === `${ORG}/`) return { body: { slug: "acme" } };
        if (seen.path === "/api/0/projects/acme/web/") return { body: { id: "11", slug: "web" } };
        return { status: 404 };
      });
      const adapter = yield* adapterWith(fake);
      const test = (projects: ReadonlyArray<string> = ["web"], secret: string | null = TOKEN) =>
        adapter.test({
          projectId: ProjectId.make("p"),
          config: { ...config, projects },
          rootPath: "/repo",
          secret: secret ?? undefined,
        });

      const missing = yield* Effect.flip(test());
      assert.strictEqual(missing._tag, "WorkForbidden");
      assert.include(missing.message, "lacks the project:read, event:read scopes");
      // Refused on its scopes alone, before the organization is asked for.
      assert.deepStrictEqual(
        fake.seen.map((seen) => seen.path),
        ["/api/0/"],
      );

      // A stronger scope of a family grants the weaker one.
      scopes = ["org:admin", "project:write", "event:read"];
      const readOnly = yield* test();
      assert.strictEqual(readOnly.identity, "sentry.io/acme/web");
      assert.include(readOnly.message ?? "", "lacks the event:write scope");

      scopes = ["org:read", "project:read", "event:write"];
      assert.deepStrictEqual(yield* test(), { identity: "sentry.io/acme/web" });
      const unknownProject = yield* Effect.flip(test(["web", "api"]));
      assert.strictEqual(unknownProject._tag, "WorkInvalid");
      assert.include(unknownProject.message, 'no project "api"');

      // A site that does not name the token's scopes is tested by its reads alone.
      scopes = null;
      assert.deepStrictEqual(yield* test(), { identity: "sentry.io/acme/web" });
      const requests = fake.seen.length;
      assert.strictEqual((yield* Effect.flip(test(["web"], null)))._tag, "WorkUnauthenticated");
      assert.strictEqual((yield* Effect.flip(test(["Not A Slug"])))._tag, "WorkInvalid");
      assert.strictEqual(fake.seen.length, requests);
    }),
  );

  it.effect("keeps a share of each rate-limit window for interactive requests", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 9, 20, 10));
      const now = yield* Clock.currentTimeMillis;
      let remaining = 10;
      let limited = false;
      const fake = fakeSentry((seen) => {
        const headers = {
          "x-sentry-rate-limit-limit": "40",
          "x-sentry-rate-limit-remaining": String(remaining),
          "x-sentry-rate-limit-reset": String(now / 1_000 + 60),
        };
        if (limited) return { status: 429, headers: { ...headers, "retry-after": "120" } };
        return { ...issueRoutes({})(seen), headers };
      });
      const adapter = yield* adapterWith(fake);
      const sent = () => fake.seen.length;
      const read = (interactive: boolean) =>
        adapter.findComment(runtime({ interactive }), WorkItemId.make("WEB-1A2"), "nothing");
      const held = Effect.fn(function* () {
        const before = sent();
        const refused = yield* Effect.flip(read(false));
        assert.strictEqual(refused._tag, "WorkRateLimited");
        // Refused here, without asking Sentry.
        assert.strictEqual(sent(), before);
        return refused._tag === "WorkRateLimited" ? refused.retryAt : undefined;
      });

      remaining = 39;
      yield* read(false);
      // The owner's own read takes the window down to its last quarter, which is left to them.
      remaining = 10;
      yield* read(true);
      assert.strictEqual(yield* held(), "2026-10-20T10:01:00.000Z");
      const before = sent();
      yield* read(true);
      assert.isAbove(sent(), before);

      // The next window starts over.
      remaining = 39;
      yield* TestClock.adjust("61 seconds");
      yield* read(false);

      // A 429 pauses the site for background reads until Sentry's own retry time.
      limited = true;
      assert.strictEqual((yield* Effect.flip(read(false)))._tag, "WorkRateLimited");
      limited = false;
      assert.strictEqual(yield* held(), "2026-10-20T10:03:01.000Z");
      yield* read(true);
      yield* TestClock.adjust("121 seconds");
      yield* read(false);
    }),
  );
});
