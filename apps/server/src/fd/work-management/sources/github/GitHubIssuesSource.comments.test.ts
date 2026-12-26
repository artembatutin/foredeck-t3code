/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import type { WorkActor } from "../../authority.ts";
import type { WorkSourceRuntime } from "../WorkSourceAdapter.ts";
import * as GitHubIssuesSource from "./GitHubIssuesSource.ts";
import * as GitHubApi from "./WorkGitHubApi.ts";

const runtime: WorkSourceRuntime = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  projectId: ProjectId.make("p"),
  kind: "github",
  identity: "github.com/acme/app",
  config: { kind: "github", host: "github.com", owner: "acme", name: "app" },
  rootPath: "/repo",
  secret: undefined,
  interactive: true,
};
const actor: WorkActor = { id: "session:test", grants: [], label: "Artem" };
const issue = WorkItemId.make("7");

const comment = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: `IC_${n}`,
  body: `Comment ${n}.`,
  createdAt: "2026-10-20T10:00:00Z",
  updatedAt: "2026-10-20T10:00:00Z",
  lastEditedAt: null,
  viewerDidAuthor: false,
  author: { login: "ann" },
  ...overrides,
});

const detail = JSON.stringify({
  data: {
    repository: {
      issue: {
        id: "I_7",
        number: 7,
        title: "Fix login",
        state: "OPEN",
        stateReason: null,
        url: "https://github.com/acme/app/issues/7",
        updatedAt: "2026-10-20T10:00:00Z",
        labels: { nodes: [] },
        assignees: { nodes: [] },
        body: "Body",
        subIssues: { nodes: [] },
        blocking: { nodes: [] },
        comments: {
          totalCount: 70,
          pageInfo: { hasPreviousPage: true, startCursor: "C21" },
          nodes: [
            ...Array.from({ length: 48 }, (_, index) => comment(index + 21)),
            comment(69, { viewerDidAuthor: true, lastEditedAt: "2026-10-21T09:00:00Z" }),
            comment(70, { viewerDidAuthor: true }),
          ],
        },
      },
    },
  },
});

interface Call {
  readonly kind: "graphql" | "rest";
  readonly operation: string;
  readonly method?: string;
  readonly path?: string;
  readonly body?: unknown;
  readonly variables?: Record<string, unknown>;
}

/** The node a comment id names: a comment of issue 7, or of issue 8, in this repository. */
const commentNode = (id: unknown) =>
  id === "IC_70"
    ? {
        ...comment(70, { viewerDidAuthor: true }),
        databaseId: 9070,
        issue: { number: 7, repository: { id: "R_1" } },
      }
    : id === "IC_OTHER"
      ? { ...comment(1), databaseId: 9001, issue: { number: 8, repository: { id: "R_1" } } }
      : null;

const stubApi = () => {
  const calls: Array<Call> = [];
  const layer = Layer.mock(GitHubApi.WorkGitHubApi)({
    graphql: (input) =>
      Effect.sync(() => {
        calls.push({
          kind: "graphql",
          operation: input.operation,
          ...(input.variables === undefined ? {} : { variables: { ...input.variables } }),
        });
        if (input.operation === "work.issue") return detail;
        if (input.operation === "work.issue.comment.read") {
          return JSON.stringify({
            data: { repository: { id: "R_1" }, node: commentNode(input.variables?.id) },
          });
        }
        return JSON.stringify({
          data: {
            repository: {
              issue: {
                comments: {
                  pageInfo: { hasPreviousPage: false, startCursor: "C1" },
                  nodes: Array.from({ length: 20 }, (_, index) => comment(index + 1)),
                },
              },
            },
          },
        });
      }),
    rest: (input) =>
      Effect.sync(() => {
        calls.push({
          kind: "rest",
          operation: input.operation,
          method: input.method ?? "GET",
          path: input.path,
          body: input.body,
        });
        const body = input.operation === "work.issue.comment" ? '{"id":9100}' : "{}";
        return { status: 200, headers: {}, body, truncated: false, invalidUtf8: false };
      }),
    credential: () => Effect.succeed({ token: Redacted.make("token"), fingerprint: "fp" }),
  });
  return { calls, layer };
};

const adapterWith = (api: ReturnType<typeof stubApi>) =>
  GitHubIssuesSource.make({ writeSpacingMs: 0 }).pipe(Effect.provide(api.layer));

describe("GitHubIssuesSource comments", () => {
  it.effect("marks the viewer's own and edited comments, and where older ones start", () =>
    Effect.gen(function* () {
      const adapter = yield* adapterWith(stubApi());
      const read = yield* adapter.get(runtime, issue);
      assert.strictEqual(read.comments.length, 50);
      assert.strictEqual(read.commentsCursor, "C21");
      const byId = new Map(read.comments.map((each) => [each.id, each]));
      assert.deepInclude(byId.get("IC_69"), { mine: true, edited: true });
      assert.deepInclude(byId.get("IC_70"), { mine: true });
      assert.isUndefined(byId.get("IC_70")?.edited);
      assert.isUndefined(byId.get("IC_21")?.mine);
    }),
  );

  it.effect("loads the page before a cursor, oldest first, and names none past the first", () =>
    Effect.gen(function* () {
      const api = stubApi();
      const adapter = yield* adapterWith(api);
      const page = yield* adapter.commentsPage!(runtime, issue, "C21");
      assert.deepStrictEqual(
        page.comments.map((each) => each.id),
        Array.from({ length: 20 }, (_, index) => `IC_${index + 1}`),
      );
      assert.isUndefined(page.cursor);
      assert.strictEqual(api.calls[0]?.variables?.before, "C21");
    }),
  );

  it.effect("edits and deletes a comment of the issue through the id REST knows it by", () =>
    Effect.gen(function* () {
      const api = stubApi();
      const adapter = yield* adapterWith(api);
      assert.isTrue((yield* adapter.readComment!(runtime, issue, "IC_70")).mine);
      yield* adapter.editComment!(runtime, issue, "IC_70", "Shipped today.");
      yield* adapter.deleteComment!(runtime, issue, "IC_70");
      assert.deepStrictEqual(
        api.calls
          .filter((call) => call.kind === "rest")
          .map(({ method, path, body }) => ({ method, path, body })),
        [
          {
            method: "PATCH",
            path: "repos/acme/app/issues/comments/9070",
            body: { body: "Shipped today." },
          },
          { method: "DELETE", path: "repos/acme/app/issues/comments/9070", body: undefined },
        ],
      );
    }),
  );

  it.effect("writes a chosen mention as the person's login, in a new and an edited comment", () =>
    Effect.gen(function* () {
      const api = stubApi();
      const adapter = yield* adapterWith(api);
      const bo = [{ id: "bochen", label: "Bo Chen" }];
      yield* adapter.comment(runtime, issue, "Over to @Bo Chen.", actor, bo);
      yield* adapter.editComment!(runtime, issue, "IC_70", "Thanks @Bo Chen", bo);
      assert.deepStrictEqual(
        api.calls.filter((call) => call.kind === "rest").map((call) => call.body),
        [{ body: "Over to @bochen." }, { body: "Thanks @bochen" }],
      );
    }),
  );

  it.effect("refuses a comment of another issue, or an id of no comment, before any write", () =>
    Effect.gen(function* () {
      const api = stubApi();
      const adapter = yield* adapterWith(api);
      for (const id of ["IC_OTHER", "IC_NONE"]) {
        const error = yield* Effect.flip(adapter.editComment!(runtime, issue, id, "x"));
        assert.strictEqual(error._tag, "WorkItemNotFound");
      }
      assert.isFalse(api.calls.some((call) => call.kind === "rest"));
    }),
  );
});
