import { assert, describe, it } from "@effect/vitest";
import {
  AuthSettingsWriteScope,
  AuthWorkReadScope,
  AuthWorkWriteScope,
} from "@t3tools/contracts/auth";
import { WorkItemId } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { type WorkActor, WorkService } from "../work-management/index.ts";
import * as Factory from "./index.ts";
import {
  authorCommits,
  fakePullRequest,
  stateOf,
  verifyCommands,
  withProject,
} from "./testkit/deliveryHarness.ts";
import { itemStatus, linkOf, reviewPasses, syncPullRequest } from "./testkit/followThrough.ts";

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope, AuthSettingsWriteScope],
  label: "owner",
};

const TOKEN = "sntryu_test-token";
const ISSUE = "/api/0/organizations/acme/issues/4001/";
const decoder = new TextDecoder();

/** One unresolved Sentry issue, its notes and the changes written to it. */
const fakeSentry = () => {
  let status = "unresolved";
  const notes: Array<string> = [];
  const updates: Array<unknown> = [];
  const routes = (method: string, path: string, body: unknown): unknown => {
    if (path === "/api/0/") {
      return { auth: { scopes: ["org:read", "project:read", "event:read", "event:write"] } };
    }
    if (path === "/api/0/organizations/acme/") return { slug: "acme" };
    if (path === "/api/0/projects/acme/web/") return { id: "11", slug: "web" };
    if (path === "/api/0/organizations/acme/shortids/WEB-1A2/") return { groupId: "4001" };
    if (path === `${ISSUE}events/latest/`) {
      return {
        entries: [
          {
            type: "exception",
            data: { values: [{ type: "TypeError", value: "cart is undefined" }] },
          },
        ],
      };
    }
    if (path === `${ISSUE}comments/`) {
      if (method !== "POST") {
        return notes
          .map((text, index) => ({
            id: `n${index}`,
            data: { text },
            user: null,
            dateCreated: "2026-10-20T10:00:00Z",
          }))
          .toReversed();
      }
      notes.push((body as { text: string }).text);
      return { id: `n${notes.length - 1}` };
    }
    if (path === ISSUE) {
      if (method === "PUT") {
        updates.push(body);
        status = (body as { status: string }).status;
      }
      return {
        id: "4001",
        shortId: "WEB-1A2",
        title: "TypeError: cart is undefined",
        status,
        project: { slug: "web" },
        permalink: "https://acme.sentry.io/issues/4001/",
      };
    }
    return undefined;
  };
  const http = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
    Effect.sync(() => {
      const answer = routes(
        request.method,
        new URL(request.url).pathname,
        request.body._tag === "Uint8Array"
          ? (JSON.parse(decoder.decode(request.body.body)) as unknown)
          : undefined,
      );
      const authorized = request.headers.authorization === `Bearer ${TOKEN}`;
      return HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(answer ?? {}), {
          status: !authorized ? 401 : answer === undefined ? 404 : 200,
        }),
      );
    }),
  );
  return { http, notes, updates };
};

describe("Factory's delivery of a Sentry issue", () => {
  it.live(
    "names the issue in its pull request, notes its progress and resolves it on merge",
    () => {
      const sentry = fakeSentry();
      return withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const work = yield* WorkService.WorkService;
            const source = yield* work.saveSource(owner, {
              projectId: world.projectId,
              label: "Errors",
              config: {
                kind: "sentry",
                baseUrl: "https://sentry.io",
                organization: "acme",
                projects: ["web"],
                query: "is:unresolved",
                closeOnMerge: true,
              },
              apiToken: TOKEN,
            });
            const itemRef = { sourceId: source.sourceId, itemId: WorkItemId.make("WEB-1A2") };
            const factory = yield* Factory.FactoryService.FactoryService;
            const { deliveryId } = yield* factory.start({ itemRef }).pipe(Effect.orDie);
            const author = yield* world.launched(deliveryId);

            yield* authorCommits(author.worktreePath, "fix: guard the missing cart");
            yield* world.endRun(author.runId, "completed");
            yield* reviewPasses(world, deliveryId);

            const state = yield* stateOf(deliveryId);
            assert.strictEqual(state.status, "pr_open");
            assert.match(state.branch, /^feature\/WEB-1A2-/);
            const [call] = world.pullRequestCalls;
            assert.match(call?.input.prTitle ?? "", /^fix: WEB-1A2 /);
            assert.deepStrictEqual(call?.input.prBody?.split("\n").slice(0, 3), [
              "Work item WEB-1A2: TypeError: cart is undefined",
              "Link: https://acme.sentry.io/issues/4001/",
              "Fixes WEB-1A2",
            ]);
            // Factory's comments reach the issue as notes, as written, and nothing resolves it yet.
            assert.deepStrictEqual(sentry.notes, [
              `Factory approved commit ${state.receipts.at(-1)?.headSha.slice(0, 7)} for this item after verify and review and opened pull request #${fakePullRequest.number} ${fakePullRequest.url}. Factory delivery ${deliveryId}, update 1.`,
            ]);
            assert.deepStrictEqual(sentry.updates, []);

            yield* syncPullRequest(
              author.threadId,
              yield* linkOf(author.threadId, fakePullRequest.number),
              "merged",
            );
            assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
            // The close-out is the one write: resolved in the next release, once.
            assert.deepStrictEqual(sentry.updates, [
              { status: "resolved", statusDetails: { inNextRelease: true } },
            ]);
            assert.strictEqual(yield* itemStatus(itemRef), "done");
          }),
        { workHost: { http: sentry.http, token: TOKEN } },
      );
    },
  );
});
