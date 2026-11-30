import * as Effect from "effect/Effect";

import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import { FactoryBranchReadError } from "./branchFacts.ts";

/**
 * The repository-relative files that differ between `baseline` and `headSha` in the worktree at
 * `path`: added, modified or deleted, with renames as a deletion and an addition.
 */
export const readChangedPaths = Effect.fn("FactoryChangedPaths.read")(function* (
  path: string,
  baseline: string,
  headSha: string,
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const result = yield* git
    .execute({
      operation: "FactoryChangedPaths.diff",
      cwd: path,
      args: ["diff", "--name-only", "--no-renames", "-z", baseline, headSha, "--"],
      timeoutMs: 30_000,
      maxOutputBytes: 10_000_000,
    })
    .pipe(
      Effect.catchTags({
        GitCommandError: (cause) =>
          Effect.fail(new FactoryBranchReadError({ operation: "changedPaths", path, cause })),
      }),
    );
  return result.stdout.split("\0").filter((name) => name.length > 0);
});
