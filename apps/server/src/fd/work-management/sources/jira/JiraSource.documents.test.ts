import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as UrlParams from "effect/http/UrlParams";

import { AGENT_BODY_MAX_CHARS } from "../../model/bounds.ts";
import type { WorkSourceRuntime } from "../WorkSourceAdapter.ts";
import * as JiraSource from "./JiraSource.ts";

const SITE = "https://acme.atlassian.net";
const runtime: WorkSourceRuntime = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  projectId: ProjectId.make("p"),
  kind: "jira",
  identity: "acme.atlassian.net/PROJ",
  config: { kind: "jira", siteUrl: SITE, projectKey: "PROJ", email: "me@acme.test" },
  rootPath: "/repo",
  secret: "token",
  interactive: false,
};
const epic = WorkItemId.make("PROJ-5");

const REQUIREMENTS = `${SITE}/wiki/spaces/ENG/pages/111/Requirements`;
const DESIGN = `${SITE}/wiki/spaces/ENG/pages/333/Design+Notes`;
const STRATEGY = `${SITE}/wiki/spaces/ORG/pages/444/Strategy`;

const text = (value: string, marks?: ReadonlyArray<unknown>) =>
  marks === undefined ? { type: "text", text: value } : { type: "text", text: value, marks };
const paragraph = (...content: ReadonlyArray<unknown>) => ({ type: "paragraph", content });
const doc = (...content: ReadonlyArray<unknown>) => ({ type: "doc", version: 1, content });
const link = (href: string) => [{ type: "link", attrs: { href } }];

const epicDescription = doc(
  paragraph(
    text("See the "),
    text("requirements", link(REQUIREMENTS)),
    text(", the "),
    text("vendor docs", link("https://example.com/docs")),
    text(" and "),
    { type: "inlineCard", attrs: { url: DESIGN } },
  ),
);

const epicRemoteLinks = [
  { id: 1, object: { url: REQUIREMENTS, title: "Requirements" } },
  { id: 2, object: { url: "https://other.atlassian.net/wiki/spaces/X/pages/222/Elsewhere" } },
  {
    id: 3,
    application: { type: "com.atlassian.confluence", name: "Confluence" },
    object: { url: `${SITE}/wiki/pages/viewpage.action?pageId=111`, title: "Requirements" },
  },
];

const requirementsPage = (content: ReadonlyArray<unknown>) => ({
  id: "111",
  title: "Checkout requirements",
  body: {
    atlas_doc_format: {
      representation: "atlas_doc_format",
      value: JSON.stringify(doc(...content)),
    },
  },
});

const table = {
  type: "table",
  content: [
    {
      type: "tableRow",
      content: [
        { type: "tableHeader", content: [paragraph(text("Requirement"))] },
        { type: "tableHeader", content: [paragraph(text("Priority"))] },
      ],
    },
    {
      type: "tableRow",
      content: [
        { type: "tableCell", content: [paragraph(text("Pay with a saved card"))] },
        { type: "tableCell", content: [paragraph(text("Must"))] },
      ],
    },
  ],
};

interface Answer {
  readonly status?: number;
  readonly body?: unknown;
}

/** A Jira site with an epic under an initiative in another project, and its Confluence page. */
const fakeSite = (page: () => Answer = () => ({ body: requirementsPage([table]) })) => {
  const seen: Array<string> = [];
  const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      const query = UrlParams.toString(request.urlParams);
      seen.push(query.length === 0 ? url.pathname : `${url.pathname}?${query}`);
      const answer = (() => {
        switch (url.pathname) {
          case "/rest/api/3/issue/PROJ-5":
            return {
              body: {
                id: "10005",
                key: "PROJ-5",
                fields: {
                  summary: "Checkout epic",
                  parent: { key: "INIT-1", fields: { summary: "Revenue" } },
                  description: epicDescription,
                },
              },
            };
          case "/rest/api/3/issue/PROJ-5/remotelink":
            return { body: epicRemoteLinks };
          case "/rest/api/3/issue/INIT-1":
            return {
              body: {
                id: "20001",
                key: "INIT-1",
                fields: { description: doc(paragraph(text("strategy", link(STRATEGY)))) },
              },
            };
          case "/rest/api/3/issue/INIT-1/remotelink":
            return { body: [{ id: 9, object: { url: REQUIREMENTS, title: "Shared" } }] };
          case "/wiki/api/v2/pages/111":
          case "/wiki/api/v2/pages/444":
            return page();
          default:
            return { status: 404, body: {} };
        }
      })() satisfies Answer;
      return HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200 }),
      );
    }),
  );
  const layer = Layer.merge(
    Layer.succeed(HttpClient.HttpClient, client),
    SourceControlRateLimit.layer,
  );
  return { seen, adapter: JiraSource.make({ readRetries: 0 }).pipe(Effect.provide(layer)) };
};

const wikiRequests = (seen: ReadonlyArray<string>) =>
  seen.filter((path) => path.startsWith("/wiki/"));

describe("JiraSource documents", () => {
  it.effect("lists a remote link and a description link once each and skips other hosts", () =>
    Effect.gen(function* () {
      const site = fakeSite();
      const adapter = yield* site.adapter;
      const documents = yield* adapter.documents!(runtime, epic, { withParent: false });
      assert.deepStrictEqual(documents, [
        { title: "Requirements", url: REQUIREMENTS },
        { title: "Design Notes", url: DESIGN },
      ]);
      assert.isFalse(site.seen.some((path) => path.startsWith("/rest/api/3/issue/INIT-1")));
      assert.deepStrictEqual(wikiRequests(site.seen), []);
    }),
  );

  it.effect("lists the parent's pages too, marked as the parent's, with withParent", () =>
    Effect.gen(function* () {
      const site = fakeSite();
      const adapter = yield* site.adapter;
      const documents = yield* adapter.documents!(runtime, epic, { withParent: true });
      assert.deepStrictEqual(documents, [
        { title: "Requirements", url: REQUIREMENTS },
        { title: "Design Notes", url: DESIGN },
        { title: "strategy", url: STRATEGY, of: "parent" },
      ]);
    }),
  );

  it.effect("reads a listed page as Markdown, with its table rendered as rows", () =>
    Effect.gen(function* () {
      const site = fakeSite(() => ({
        body: requirementsPage([paragraph(text("Scope")), table]),
      }));
      const adapter = yield* site.adapter;
      const read = yield* adapter.readDocument!(runtime, epic, { url: REQUIREMENTS, part: 1 });
      assert.deepStrictEqual(read, {
        title: "Checkout requirements",
        url: REQUIREMENTS,
        body: [
          "Scope",
          "",
          "| Requirement | Priority |",
          "| --- | --- |",
          "| Pay with a saved card | Must |",
        ].join("\n"),
        part: 1,
        truncated: false,
      });
      assert.deepStrictEqual(wikiRequests(site.seen), [
        "/wiki/api/v2/pages/111?body-format=atlas_doc_format",
      ]);
    }),
  );

  it.effect("reads links to this site's issues as their keys", () =>
    Effect.gen(function* () {
      const card = (url: string) => ({ type: "inlineCard", attrs: { url } });
      const other = "https://other.atlassian.net/browse/PROJ-8";
      const site = fakeSite(() => ({
        body: requirementsPage([
          paragraph(text("See "), card(`${SITE}/browse/PROJ-7`), text(" and "), card(other)),
        ]),
      }));
      const adapter = yield* site.adapter;
      const read = yield* adapter.readDocument!(runtime, epic, { url: REQUIREMENTS, part: 1 });
      assert.strictEqual(read.body, `See PROJ-7 and <${other}>`);
    }),
  );

  it.effect("reads a page only the parent links to", () =>
    Effect.gen(function* () {
      const site = fakeSite();
      const adapter = yield* site.adapter;
      const read = yield* adapter.readDocument!(runtime, epic, { url: STRATEGY, part: 1 });
      assert.strictEqual(read.url, STRATEGY);
      assert.deepStrictEqual(wikiRequests(site.seen), [
        "/wiki/api/v2/pages/444?body-format=atlas_doc_format",
      ]);
    }),
  );

  it.effect.each([
    ["not linked from the item", `${SITE}/wiki/spaces/ENG/pages/999/Secret`, "does not link"],
    [
      "on another origin",
      "https://other.atlassian.net/wiki/spaces/X/pages/111/R",
      "Confluence pages of",
    ],
    [
      "over http",
      "http://acme.atlassian.net/wiki/spaces/ENG/pages/111/Requirements",
      "Confluence pages of",
    ],
    ["outside /wiki/", `${SITE}/rest/api/3/issue/PROJ-5?pages/111`, "Confluence pages of"],
    ["a short link", `${SITE}/wiki/x/AbCd`, "full URL"],
  ] as const)("refuses a URL %s without requesting it", ([, url, reason]) =>
    Effect.gen(function* () {
      const site = fakeSite();
      const adapter = yield* site.adapter;
      const error = yield* Effect.flip(adapter.readDocument!(runtime, epic, { url, part: 1 }));
      assert.strictEqual(error._tag, "WorkInvalid");
      assert.include(error.message, reason);
      assert.deepStrictEqual(wikiRequests(site.seen), []);
    }),
  );

  it.effect("makes no request at all for a URL off the site or outside /wiki/", () =>
    Effect.gen(function* () {
      const site = fakeSite();
      const adapter = yield* site.adapter;
      for (const url of [
        "https://evil.test/wiki/spaces/ENG/pages/111/Requirements",
        `${SITE}/secure/pages/111`,
      ]) {
        yield* Effect.flip(adapter.readDocument!(runtime, epic, { url, part: 1 }));
      }
      assert.deepStrictEqual(site.seen, []);
    }),
  );

  it.effect("returns a long page in parts, the first marked truncated", () =>
    Effect.gen(function* () {
      const line = "A requirement that the checkout must meet in full.";
      const paragraphs = Array.from({ length: 500 }, (_, index) =>
        paragraph(text(`${index} ${line}`)),
      );
      const site = fakeSite(() => ({ body: requirementsPage(paragraphs) }));
      const adapter = yield* site.adapter;
      const first = yield* adapter.readDocument!(runtime, epic, { url: REQUIREMENTS, part: 1 });
      assert.isTrue(first.truncated);
      assert.strictEqual(first.body.length, AGENT_BODY_MAX_CHARS);
      const second = yield* adapter.readDocument!(runtime, epic, { url: REQUIREMENTS, part: 2 });
      assert.strictEqual(second.part, 2);
      assert.isFalse(second.truncated);
      const whole = paragraphs.map((_, index) => `${index} ${line}`).join("\n\n");
      assert.strictEqual(`${first.body}${second.body}`, whole);
      const beyond = yield* Effect.flip(
        adapter.readDocument!(runtime, epic, { url: REQUIREMENTS, part: 3 }),
      );
      assert.strictEqual(beyond.message, "The page has 2 parts.");
    }),
  );

  it.effect.each([401, 403])(
    "answers a %d with the page named, as a refusal of that page",
    (status) =>
      Effect.gen(function* () {
        const site = fakeSite(() => ({ status, body: { message: "No" } }));
        const adapter = yield* site.adapter;
        const error = yield* Effect.flip(
          adapter.readDocument!(runtime, epic, { url: REQUIREMENTS, part: 1 }),
        );
        assert.strictEqual(error._tag, "WorkForbidden");
        assert.strictEqual(
          error.message,
          `The Jira API token cannot read the Confluence page "Requirements" (${REQUIREMENTS}).`,
        );
      }),
  );
});
