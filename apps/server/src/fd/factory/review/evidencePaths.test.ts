import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { FactoryReview } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  checkChangedEvidence,
  checkEvidencePaths,
  validateReviewInWorktree,
} from "./evidencePaths.ts";
import type { FactoryReviewContext, FactoryReviewProblem } from "./validate.ts";

const decodeReview = Schema.decodeUnknownSync(FactoryReview);

type Check = FactoryReview["acceptance"][number];

const reviewWith = (acceptance: ReadonlyArray<Partial<Check> & { paths: string[] }>) =>
  decodeReview({
    verdict: "pass",
    findings: [],
    acceptance: acceptance.map((entry, index) => ({
      criterion: index + 1,
      requirement: "The change does what the task asks.",
      status: "verified",
      evidence: "The focused test covers it.",
      ...entry,
    })),
    missing_evidence: [],
  });

const context: FactoryReviewContext = { criteriaCount: null, blockingSeverities: ["high"] };

/** A worktree with `src/a.ts`, and a directory outside it holding `secret.txt`. */
const makeDirectories = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const worktree = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-review-wt-" });
  const outside = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-review-out-" });
  yield* fileSystem.makeDirectory(path.join(worktree, "src"));
  yield* fileSystem.writeFileString(path.join(worktree, "src", "a.ts"), "export {};\n");
  yield* fileSystem.writeFileString(path.join(outside, "secret.txt"), "outside\n");
  return { worktree, outside };
});

describe("checkEvidencePaths", () => {
  it.effect("accepts existing files and symlinks that stay inside the worktree", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { worktree } = yield* makeDirectories;
      yield* fileSystem.symlink(path.join(worktree, "src", "a.ts"), path.join(worktree, "link.ts"));
      // A name starting with ".." is inside the worktree, not a parent directory.
      yield* fileSystem.writeFileString(path.join(worktree, "..notes.md"), "notes\n");
      const review = reviewWith([
        { paths: ["src/a.ts", "src"] },
        { paths: ["link.ts", "..notes.md"] },
      ]);

      assert.deepStrictEqual(yield* checkEvidencePaths(worktree, review), []);
      const changed = ["src/a.ts", "link.ts"];
      assert.deepStrictEqual(yield* validateReviewInWorktree(worktree, review, context, changed), {
        status: "passing",
        findings: { high: 0, medium: 0, low: 0 },
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("makes the review invalid for a missing file, naming the path", () =>
    Effect.gen(function* () {
      const { worktree } = yield* makeDirectories;
      const review = reviewWith([{ paths: ["src/a.ts", "src/missing.test.ts"] }]);

      assert.deepStrictEqual(
        yield* validateReviewInWorktree(worktree, review, context, ["src/a.ts"]),
        {
          status: "invalid",
          problems: [
            {
              rule: "evidence_path_missing",
              description: 'Evidence path "src/missing.test.ts" does not exist in the worktree.',
            },
          ],
        },
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("makes the review invalid for names too long to exist, naming each path", () =>
    Effect.gen(function* () {
      const { worktree } = yield* makeDirectories;
      // One name past the 255-byte limit, and a path past macOS's 1024-byte limit once joined
      // to the worktree (Linux allows it and reports it missing). Both decode as a review.
      const longName = "a".repeat(256);
      const longPath = Array.from({ length: 4 }, () => "b".repeat(250)).join("/");
      const review = reviewWith([{ paths: [longName, longPath] }]);

      assert.deepStrictEqual(
        yield* validateReviewInWorktree(worktree, review, context, [longName]),
        {
          status: "invalid",
          problems: [
            {
              rule: "evidence_path_missing",
              description: `Evidence path "${longName}" does not exist in the worktree.`,
            },
            {
              rule: "evidence_path_missing",
              description: `Evidence path "${longPath}" does not exist in the worktree.`,
            },
          ],
        },
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("makes the review invalid for a symlink resolving outside the worktree", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { worktree, outside } = yield* makeDirectories;
      yield* fileSystem.symlink(path.join(outside, "secret.txt"), path.join(worktree, "leak.txt"));
      yield* fileSystem.symlink(outside, path.join(worktree, "src", "out"));
      const review = reviewWith([{ paths: ["leak.txt"] }, { paths: ["src/out/secret.txt"] }]);
      const changed = ["leak.txt", "src/out/secret.txt"];

      assert.deepStrictEqual(yield* validateReviewInWorktree(worktree, review, context, changed), {
        status: "invalid",
        problems: [
          {
            rule: "evidence_path_outside_worktree",
            description: 'Evidence path "leak.txt" resolves outside the worktree.',
          },
          {
            rule: "evidence_path_outside_worktree",
            description: 'Evidence path "src/out/secret.txt" resolves outside the worktree.',
          },
        ],
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("does not resolve the paths of failed or untested criteria", () =>
    Effect.gen(function* () {
      const { worktree } = yield* makeDirectories;
      const review = reviewWith([
        { paths: ["src/a.ts"] },
        { status: "untested", paths: ["src/missing.test.ts"] },
        { status: "failed", paths: ["src/also-missing.test.ts"] },
      ]);

      assert.deepStrictEqual(yield* checkEvidencePaths(worktree, review), []);
      const validation = yield* validateReviewInWorktree(worktree, review, context, ["src/a.ts"]);
      assert.strictEqual(validation.status, "blocking");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reports path problems together with structural problems", () =>
    Effect.gen(function* () {
      const { worktree } = yield* makeDirectories;
      const review = reviewWith([
        { criterion: 1, paths: ["src/missing.test.ts"] },
        { criterion: 1, paths: ["src/a.ts"] },
      ]);

      const validation = yield* validateReviewInWorktree(worktree, review, context, ["src/a.ts"]);
      assert.deepStrictEqual(
        validation.status === "invalid" && validation.problems.map((problem) => problem.rule),
        ["repeated_criterion", "evidence_path_missing", "evidence_not_changed"],
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("fails with a typed error when the worktree does not exist", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { worktree } = yield* makeDirectories;
      const gone = path.join(worktree, "gone");
      const error = yield* Effect.flip(
        checkEvidencePaths(gone, reviewWith([{ paths: ["src/a.ts"] }])),
      );
      assert.strictEqual(error._tag, "FactoryEvidencePathError");
      assert.strictEqual(error.path, gone);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

const notChanged = (criterion: number): FactoryReviewProblem => ({
  rule: "evidence_not_changed",
  description: `Criterion ${criterion} is verified, but none of its paths is a file this branch changed; cite a changed file that proves it, such as its test, or mark it untested.`,
});

describe("checkChangedEvidence", () => {
  const changed = ["src/a.ts", "src/a.test.ts", "docs/guide.md"];

  it.each([
    { name: "a changed file", paths: ["src/a.test.ts"] },
    { name: "one changed file among unchanged ones", paths: ["README.md", "src/a.test.ts"] },
    { name: "a changed file beside the directory holding it", paths: ["src", "src/a.test.ts"] },
  ])("accepts a verified criterion citing $name", ({ paths }) => {
    assert.deepStrictEqual(checkChangedEvidence(reviewWith([{ paths }]), changed), []);
  });

  it.each([
    { name: "only unchanged files", paths: ["README.md", "src/b.ts"] },
    { name: "a name that merely starts like a changed file", paths: ["src/a"] },
    { name: "no paths at all", paths: [] },
    { name: "only a directory holding a changed file", paths: ["src"] },
    { name: "only a top-level directory holding changed files", paths: ["src", "docs"] },
  ])("rejects a verified criterion citing $name, naming it", ({ paths }) => {
    const review = reviewWith([{ paths: ["src/a.ts"] }, { paths }]);
    assert.deepStrictEqual(checkChangedEvidence(review, changed), [notChanged(2)]);
  });

  it("rejects every verified criterion when the branch changed nothing", () => {
    const review = reviewWith([{ paths: ["src/a.ts"] }, { paths: ["src/a.test.ts"] }]);
    assert.deepStrictEqual(checkChangedEvidence(review, []), [notChanged(1), notChanged(2)]);
  });

  it("does not judge the paths of failed or untested criteria", () => {
    const review = reviewWith([
      { status: "untested", paths: ["README.md"] },
      { status: "failed", paths: [] },
    ]);
    assert.deepStrictEqual(checkChangedEvidence(review, changed), []);
  });

  it.effect("makes the review invalid when a verified criterion cites only unchanged files", () =>
    Effect.gen(function* () {
      const { worktree } = yield* makeDirectories;
      const review = reviewWith([{ paths: ["src/a.ts"] }]);

      assert.deepStrictEqual(yield* validateReviewInWorktree(worktree, review, context, []), {
        status: "invalid",
        problems: [notChanged(1)],
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("checkEvidencePaths in a workspace of several repositories", () => {
  it.effect(
    "resolves a path in the worktree of the repository it names, even one beside the project folder",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { worktree: project, outside: shared } = yield* makeDirectories;
        yield* fileSystem.writeFileString(path.join(shared, "format.ts"), "export {};\n");
        const repositories = [
          { name: "", path: project },
          { name: "shared", path: shared },
        ];

        assert.deepStrictEqual(
          yield* checkEvidencePaths(
            project,
            reviewWith([{ paths: ["shared/format.ts", "src/a.ts"] }]),
            repositories,
          ),
          [],
        );
        // Inside the named repository only: another one's file is not there.
        assert.deepStrictEqual(
          yield* checkEvidencePaths(
            project,
            reviewWith([{ paths: ["shared/a.ts"] }]),
            repositories,
          ),
          [
            {
              rule: "evidence_path_missing",
              description: 'Evidence path "shared/a.ts" does not exist in the worktree.',
            },
          ],
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
