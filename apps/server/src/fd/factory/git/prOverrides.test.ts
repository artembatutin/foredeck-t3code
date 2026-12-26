import { assert, describe, expect, it } from "@effect/vitest";
import { GitRunStackedActionInput } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { base, branch, changeRequest, generated, git, setup } from "../testkit/fakeHost.ts";

const decodeInput = Schema.decodeUnknownSync(GitRunStackedActionInput);
const decodeInputExit = Schema.decodeUnknownExit(GitRunStackedActionInput);

const overrides = {
  prTitle: "fd-aaaaaa: Add the export button",
  prBody: "Delivers fd-aaaaaa.\n\n## Accepted tasks\n- fd-aaaaaa: Add the export button",
};

type Overrides = Pick<GitRunStackedActionInput, "prTitle" | "prBody">;

describe("GitRunStackedActionInput PR text overrides", () => {
  const legacy = {
    actionId: "action-1",
    cwd: "/repo",
    action: "commit_push_pr",
    commitMessage: "feat: add the export button",
    threadId: "thread-author",
  };

  it("decodes a payload without overrides unchanged", () => {
    const decoded = decodeInput(legacy);
    expect(decoded).toStrictEqual(legacy);
    assert.isFalse("prTitle" in decoded);
    assert.isFalse("prBody" in decoded);
  });

  it("decodes both overrides, trimmed", () => {
    const decoded = decodeInput({
      ...legacy,
      prTitle: `  ${overrides.prTitle}\n`,
      prBody: `\n${overrides.prBody}  `,
    });
    expect(decoded).toStrictEqual({ ...legacy, ...overrides });
  });

  it("accepts each override at its length bound", () => {
    const decoded = decodeInput({
      ...legacy,
      prTitle: "t".repeat(256),
      prBody: "b".repeat(65_536),
    });
    assert.strictEqual(decoded.prTitle?.length, 256);
    assert.strictEqual(decoded.prBody?.length, 65_536);
  });

  it.each([
    ["an empty title", { prTitle: "" }],
    ["a blank title", { prTitle: " \n\t " }],
    ["an over-length title", { prTitle: "t".repeat(257) }],
    ["an empty body", { prBody: "" }],
    ["a blank body", { prBody: "\n  \n" }],
    ["an over-length body", { prBody: "b".repeat(65_537) }],
  ])("rejects %s", (_name, value) => {
    assert.isTrue(Exit.isFailure(decodeInputExit({ ...legacy, ...value })));
  });
});

it.layer(base)("GitManager PR text overrides", (it) => {
  it.effect("create_pr opens the PR with both overrides and generates nothing", () =>
    Effect.gen(function* () {
      const { host, run, prContentRequests } = yield* setup({ generation: "refuse" });

      const result = yield* run({ action: "create_pr", ...overrides });

      assert.deepStrictEqual(host.created, [
        {
          baseRefName: "main",
          headSelector: branch,
          title: overrides.prTitle,
          body: overrides.prBody,
        },
      ]);
      assert.strictEqual(prContentRequests(), 0);
      assert.strictEqual(result.pr.status, "created");
      assert.strictEqual(result.pr.title, overrides.prTitle);
      assert.strictEqual(result.pr.number, 101);
    }),
  );

  it.effect("commit_push_pr commits, pushes and opens the PR with both overrides", () =>
    Effect.gen(function* () {
      const { repo, host, run, prContentRequests } = yield* setup({ generation: "refuse" });
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fileSystem.writeFileString(path.join(repo, "menu.txt"), "menu\n");

      const result = yield* run({ action: "commit_push_pr", ...overrides });

      assert.strictEqual(result.commit.status, "created");
      assert.strictEqual(result.push.status, "pushed");
      assert.strictEqual(
        yield* git(repo, ["rev-parse", `origin/${branch}`]),
        yield* git(repo, ["rev-parse", "HEAD"]),
      );
      assert.deepStrictEqual(
        host.created.map(({ title, body }) => ({ title, body })),
        [{ title: overrides.prTitle, body: overrides.prBody }],
      );
      assert.strictEqual(prContentRequests(), 0);
      assert.strictEqual(result.pr.status, "created");
      assert.strictEqual(result.pr.title, overrides.prTitle);
    }),
  );

  it.effect.each<[string, Overrides, { readonly title: string; readonly body: string }]>([
    ["no override", {}, generated],
    ["only a title", { prTitle: overrides.prTitle }, { ...generated, title: overrides.prTitle }],
    ["only a body", { prBody: overrides.prBody }, { ...generated, body: overrides.prBody }],
  ])("create_pr with %s generates what is missing", ([, given, expected]) =>
    Effect.gen(function* () {
      const { host, run, prContentRequests } = yield* setup({ generation: "generate" });

      const result = yield* run({ action: "create_pr", ...given });

      assert.deepStrictEqual(
        host.created.map(({ title, body }) => ({ title, body })),
        [expected],
      );
      assert.strictEqual(prContentRequests(), 1);
      assert.strictEqual(result.pr.status, "created");
      assert.strictEqual(result.pr.title, expected.title);
    }),
  );

  it.effect.each<[string, Overrides]>([
    ["no override", {}],
    ["both overrides", overrides],
    ["only a title", { prTitle: overrides.prTitle }],
  ])("an open PR is returned as it is, with %s", ([, given]) =>
    Effect.gen(function* () {
      const existing = changeRequest(42, "feat: the export button as first opened");
      const { host, run, prContentRequests } = yield* setup({
        generation: "refuse",
        open: [existing],
      });

      const result = yield* run({ action: "create_pr", ...given });

      assert.deepStrictEqual(result.pr, {
        status: "opened_existing",
        url: existing.url,
        number: 42,
        baseBranch: "main",
        headBranch: branch,
        title: existing.title,
      });
      assert.deepStrictEqual(host.created, []);
      assert.strictEqual(prContentRequests(), 0);
    }),
  );
});
