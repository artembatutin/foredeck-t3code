import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { WorkComment, WorkItemId } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";

import { WorkItemNotFound } from "./errors.ts";
import type { WorkSourceAdapter } from "./sources/WorkSourceAdapter.ts";
import {
  type FakeAdapter,
  fakeAdapter,
  jiraConfig,
  makeHarness,
  owner,
  projectRow,
  reader,
} from "./testkit/fakes.ts";
import * as WorkService from "./WorkService.ts";

const alpha = ProjectId.make("project-alpha");

const comment = (id: string, body: string, extra: Partial<WorkComment> = {}): WorkComment => ({
  id,
  author: { id: "me-1", label: "Me" },
  body,
  createdAt: "2026-12-10T10:00:00.000Z",
  updatedAt: null,
  ...extra,
});

const RESULT = "The thread finished its run. Foredeck thread thread-1, result.";

/** A Jira fake whose comments live on the stored item and can be edited, deleted and paged. */
const withCommentEdits = (fake: FakeAdapter, older: ReadonlyArray<WorkComment>) => {
  const calls: Array<string> = [];
  const commentsOf = (itemId: WorkItemId) => fake.item(itemId)?.comments ?? [];
  const find = (itemId: WorkItemId, commentId: string) => {
    const found = commentsOf(itemId).find((each) => each.id === commentId);
    return found === undefined
      ? Effect.fail(new WorkItemNotFound({ itemId, detail: "no such comment" }))
      : Effect.succeed(found);
  };
  const adapter: WorkSourceAdapter = {
    ...fake.adapter,
    capabilities: { ...fake.adapter.capabilities, commentEdits: true },
    commentsPage: (_runtime, _itemId, cursor) =>
      Effect.sync(() => {
        calls.push(`commentsPage:${cursor}`);
        return { comments: older };
      }),
    readComment: (_runtime, itemId, commentId) => find(itemId, commentId),
    editComment: (_runtime, itemId, commentId, body) =>
      Effect.sync(() => {
        calls.push(`editComment:${commentId}`);
        fake.edit(itemId, {
          comments: commentsOf(itemId).map((each) =>
            each.id === commentId ? { ...each, body, edited: true } : each,
          ),
        });
      }),
    deleteComment: (_runtime, itemId, commentId) =>
      Effect.sync(() => {
        calls.push(`deleteComment:${commentId}`);
        fake.edit(itemId, {
          comments: commentsOf(itemId).filter((each) => each.id !== commentId),
        });
      }),
  };
  return { adapter, calls };
};

const setUp = (adapter: WorkSourceAdapter) => {
  const harness = makeHarness([adapter]);
  harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
  return harness.layer;
};

const jiraItem = (fake: FakeAdapter) =>
  Effect.gen(function* () {
    const work = yield* WorkService.WorkService;
    const source = yield* work.saveSource(owner, {
      projectId: alpha,
      label: "PROJ",
      config: jiraConfig("PROJ"),
      apiToken: "token",
    });
    const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Fix login" });
    fake.edit(item.ref.itemId, {
      comments: [
        comment("c1", "Mine.", { mine: true }),
        comment("c2", "Theirs.", { author: { id: "other", label: "Ann" } }),
        comment("c3", RESULT, { mine: true }),
        comment("c4", "A table I wrote.", { mine: true, partial: true }),
      ],
      commentsTruncated: true,
      commentsCursor: "50",
    });
    return { work, ref: item.ref };
  });

describe("WorkService comments", () => {
  it.effect("edits the account's own comment in the source, and the item shows it edited", () => {
    const fake = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    const source = withCommentEdits(fake, []);
    return Effect.gen(function* () {
      const { work, ref } = yield* jiraItem(fake);
      yield* work.editComment(owner, { ref, commentId: "c1", body: "Mine, reworded." });
      assert.deepStrictEqual(source.calls, ["editComment:c1"]);
      const item = yield* work.getItem(owner, { ref });
      assert.deepInclude(item.comments[0], { body: "Mine, reworded.", edited: true });

      yield* work.deleteComment(owner, { ref, commentId: "c1" });
      const after = yield* work.getItem(owner, { ref });
      assert.isFalse(after.comments.some((each) => each.id === "c1"));
    }).pipe(Effect.provide(setUp(source.adapter)));
  });

  it.effect("hands the people a comment or an edit mentions to the source", () => {
    const fake = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    const source = withCommentEdits(fake, []);
    const mentioned: Array<unknown> = [];
    const adapter: WorkSourceAdapter = {
      ...source.adapter,
      comment: (runtime, itemId, body, actor, mentions) => {
        mentioned.push(mentions);
        return source.adapter.comment(runtime, itemId, body, actor);
      },
      editComment: (runtime, itemId, commentId, body, mentions) => {
        mentioned.push(mentions);
        return source.adapter.editComment!(runtime, itemId, commentId, body);
      },
    };
    const bo = [{ id: "acc-bo", label: "Bo Chen" }];
    return Effect.gen(function* () {
      const { work, ref } = yield* jiraItem(fake);
      yield* work.addComment(owner, { ref, body: "Over to @Bo Chen", mentions: bo });
      yield* work.editComment(owner, {
        ref,
        commentId: "c1",
        body: "Thanks @Bo Chen",
        mentions: bo,
      });
      yield* work.addComment(owner, { ref, body: "No one" });
      assert.deepStrictEqual(mentioned, [bo, bo, []]);
    }).pipe(Effect.provide(setUp(adapter)));
  });

  it.effect("marks the comments Work posted, and refuses to change them or another's", () => {
    const fake = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    const source = withCommentEdits(fake, []);
    return Effect.gen(function* () {
      const { work, ref } = yield* jiraItem(fake);
      const item = yield* work.getItem(owner, { ref });
      assert.deepStrictEqual(
        item.comments.map((each) => each.postedByWork === true),
        [false, false, true, false],
      );
      for (const commentId of ["c2", "c3"]) {
        const edit = yield* Effect.flip(work.editComment(owner, { ref, commentId, body: "x" }));
        assert.strictEqual(edit._tag, "WorkForbidden");
        const remove = yield* Effect.flip(work.deleteComment(owner, { ref, commentId }));
        assert.strictEqual(remove._tag, "WorkForbidden");
      }
      const partial = yield* Effect.flip(
        work.editComment(owner, { ref, commentId: "c4", body: "x" }),
      );
      assert.strictEqual(partial._tag, "WorkUnsupported");
      const denied = yield* Effect.flip(
        work.editComment(reader, { ref, commentId: "c1", body: "x" }),
      );
      assert.strictEqual(denied._tag, "WorkPermissionDenied");
      assert.deepStrictEqual(source.calls, []);
    }).pipe(Effect.provide(setUp(source.adapter)));
  });

  it.effect("loads an older page with its Work comments marked", () => {
    const fake = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    const source = withCommentEdits(fake, [comment("c0", RESULT), comment("c00", "Early.")]);
    return Effect.gen(function* () {
      const { work, ref } = yield* jiraItem(fake);
      const item = yield* work.getItem(reader, { ref });
      assert.strictEqual(item.commentsCursor, "50");
      const page = yield* work.commentsPage(reader, { ref, cursor: "50" });
      assert.deepStrictEqual(source.calls, ["commentsPage:50"]);
      assert.deepStrictEqual(
        page.comments.map((each) => [each.id, each.postedByWork === true]),
        [
          ["c0", true],
          ["c00", false],
        ],
      );
      assert.isUndefined(page.cursor);
    }).pipe(Effect.provide(setUp(source.adapter)));
  });

  it.effect("refuses to change a comment where the source keeps them added only", () => {
    const fake = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    return Effect.gen(function* () {
      const { work, ref } = yield* jiraItem(fake);
      const edit = yield* Effect.flip(work.editComment(owner, { ref, commentId: "c1", body: "x" }));
      assert.strictEqual(edit._tag, "WorkUnsupported");
      const older = yield* Effect.flip(work.commentsPage(owner, { ref, cursor: "50" }));
      assert.strictEqual(older._tag, "WorkUnsupported");
    }).pipe(Effect.provide(setUp(fake.adapter)));
  });
});
