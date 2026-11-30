import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";

/** The project's repository has no remote, so a delivery could never open its pull request. */
export class FactoryRemoteMissingError extends Schema.TaggedError<FactoryRemoteMissingError>()(
  "FactoryRemoteMissingError",
  { workspaceRoot: Schema.String },
) {
  override get message(): string {
    return `The repository at ${this.workspaceRoot} has no Git remote for a delivery's pull request.`;
  }
}

/**
 * Whether the repository at `cwd` has no remote at all, so no delivery could ever publish its
 * pull request. Checked before a start so the refusal comes before any agent work, not after it.
 * False when Git cannot read the repository: the launch reports that itself.
 */
export const hasNoRemote = Effect.fn("FactoryRemote.hasNoRemote")(function* (cwd: string) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  return yield* git
    .execute({
      operation: "FactoryRemote.list",
      cwd,
      args: ["remote"],
      allowNonZeroExit: true,
      timeoutMs: 30_000,
    })
    .pipe(
      Effect.map((result) => result.exitCode === 0 && result.stdout.trim().length === 0),
      Effect.catchTags({ GitCommandError: () => Effect.succeed(false) }),
    );
});
