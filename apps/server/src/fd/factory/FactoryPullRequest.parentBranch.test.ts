import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";

import { type WorkActor, WorkService } from "../work-management/index.ts";
import {
  fakePullRequest,
  git,
  stateOf,
  verifyCommands,
  withProject,
} from "./testkit/deliveryHarness.ts";
import { itemStatus, linkOf, openSingle, syncPullRequest } from "./testkit/followThrough.ts";

/**
 * The close-out of an item's merge, on the server's real stack, when the item was its parent's last
 * child: the parent's pull request is opened then. The project's remote is on no host this server
 * knows, so opening it fails, which must leave the child's delivery done.
 */

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
};

const identity = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];

describe("Factory's close-out of a parent's last child", () => {
  it.live("writes a Work note on the parent when its pull request cannot open, ending done", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const parent = yield* work.createItem(owner, {
          sourceId: world.itemRef.sourceId,
          title: "Ship the export",
        });
        yield* work.updateItem(owner, { ref: world.itemRef, parent: parent.ref.itemId });
        yield* git(world.root, ["add", "-A"]);
        yield* git(world.root, [...identity, "commit", "--no-verify", "-m", "docs: group tasks"]);
        // The parent's branch is made from main and records it as its base.
        yield* git(world.root, ["push", "--quiet", "origin", "main"]);

        const { deliveryId, threadId: author } = yield* openSingle(world);
        // The child's pull request merges into the parent's branch on the host.
        const branch = `refs/remotes/origin/release/${parent.key}`;
        const merged = yield* git(world.root, [
          ...identity,
          "commit-tree",
          `${branch}^{tree}`,
          "-p",
          branch,
          "-m",
          "feat: add the export button",
        ]);
        yield* git(world.root, [
          "push",
          "--quiet",
          "origin",
          `${merged}:refs/heads/release/${parent.key}`,
        ]);

        yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        assert.strictEqual(yield* itemStatus(world.itemRef), "done");
        // Noted on the parent, which stays open for its owner.
        const notes = world.commentCalls
          .filter(({ input }) => input.ref.itemId === parent.ref.itemId)
          .map(({ input }) => input.body);
        assert.lengthOf(notes, 1);
        assert.match(
          notes[0] ?? "",
          /^Factory could not open the pull request for this item's branch now that all its children are done: /,
        );
        assert.strictEqual(yield* itemStatus(parent.ref), "todo");
      }).pipe(Effect.orDie),
    ),
  );
});
