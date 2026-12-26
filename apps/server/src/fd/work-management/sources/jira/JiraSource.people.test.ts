import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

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

const users = [
  {
    accountId: "acc-arthur",
    displayName: "Arthur Lee",
    emailAddress: "arthur@acme.test",
    avatarUrls: { "24x24": "https://avatars.example/arthur-24.png" },
  },
  { accountId: "acc-hidden", displayName: "Arthur Lee" },
];

const layer = Layer.merge(
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(
            new URL(request.url).pathname === "/rest/api/3/user/assignable/search"
              ? JSON.stringify(users)
              : "{}",
          ),
        ),
      ),
    ),
  ),
  SourceControlRateLimit.layer,
);

describe("JiraSource people", () => {
  it.effect("offers each person's email and picture where Jira shows them", () =>
    Effect.gen(function* () {
      const adapter = yield* JiraSource.make({ readRetries: 0, issueWriteSpacingMs: 0 });
      const people = yield* adapter.people(runtime, { sourceId, query: "art" });
      assert.deepStrictEqual(people, [
        {
          id: "acc-arthur",
          label: "Arthur Lee",
          detail: "arthur@acme.test",
          avatarUrl: "https://avatars.example/arthur-24.png",
        },
        { id: "acc-hidden", label: "Arthur Lee" },
      ]);
    }).pipe(Effect.provide(layer)),
  );
});
