import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";

/** The names a new delivery tries: its item's branch name, then `-2` up to this suffix. */
const MAX_SUFFIX = 100;

/** Every name from `base` to `base-100` is held by an earlier delivery or an existing ref. */
export class FactoryBranchUnavailableError extends Schema.TaggedError<FactoryBranchUnavailableError>()(
  "FactoryBranchUnavailableError",
  { base: Schema.String },
) {
  override get message(): string {
    return `Factory found no free branch name for ${this.base}: earlier deliveries and existing branches hold every numbered name.`;
  }
}

/**
 * Whether a ref in any namespace ends in `name` (a local branch, a remote-tracking branch, a
 * tag), as `GitWorkflowService.hasRefNamed` asks it. Null when Git cannot read the repository.
 */
const refNamed = (git: GitVcsDriver.GitVcsDriver["Service"], cwd: string, name: string) =>
  // No ref name holds a pattern character; one here would widen the match.
  /[*?[\\]/.test(name)
    ? Effect.succeed(false)
    : git
        .execute({
          operation: "FactoryFreshBranch.refNamed",
          cwd,
          args: ["for-each-ref", "--count=1", "--format=%(refname)", `refs/**/${name}`],
          allowNonZeroExit: true,
          timeoutMs: 30_000,
        })
        .pipe(
          Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim().length > 0 : null)),
          Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
        );

/**
 * The first of `base`, `base-2`, … that no earlier delivery of the item recorded (`taken`) and no
 * ref at `cwd` carries; with several repositories, at none of them, since one branch name spans
 * them all. A new delivery never takes over a branch, so earlier deliveries and threads started
 * outside Factory keep theirs. An unreadable repository hides nothing; the launch reports it.
 */
export const freshBranchName = Effect.fn("FactoryFreshBranch.name")(function* (input: {
  readonly cwd: string | ReadonlyArray<string>;
  readonly base: string;
  readonly taken: ReadonlyArray<string>;
}) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const taken = new Set(input.taken);
  const cwds = typeof input.cwd === "string" ? [input.cwd] : input.cwd;
  candidates: for (let suffix = 1; suffix <= MAX_SUFFIX; suffix += 1) {
    const candidate = suffix === 1 ? input.base : `${input.base}-${suffix}`;
    if (taken.has(candidate)) continue;
    // Free, or unreadable (null): the launch has the last word either way.
    for (const cwd of cwds) {
      if ((yield* refNamed(git, cwd, candidate)) === true) continue candidates;
    }
    return candidate;
  }
  return yield* new FactoryBranchUnavailableError({ base: input.base });
});
