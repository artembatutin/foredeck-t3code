import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";

/**
 * A test's Git arguments for `cwd`, naming a bare repository with `--git-dir`: core runs Git with
 * `safe.bareRepository=explicit`, so a bare repository opens only when named. A bare repository
 * keeps `HEAD` at its root; a checkout keeps it under `.git`.
 */
export const explicitBare = (cwd: string, args: ReadonlyArray<string>) =>
  args[0] === "init"
    ? Effect.succeed(args)
    : Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
        fileSystem.exists(`${cwd}/HEAD`).pipe(
          Effect.orElseSucceed(() => false),
          Effect.map((bare) => (bare ? ["--git-dir", cwd, ...args] : args)),
        ),
      );

class TestGitFailed extends Schema.TaggedError<TestGitFailed>()("TestGitFailed", {
  cwd: Schema.String,
  args: Schema.Array(Schema.String),
  exitCode: Schema.Number,
  stderr: Schema.String,
}) {
  override get message() {
    return `git ${this.args.join(" ")} exited ${this.exitCode} in ${this.cwd}: ${this.stderr.trim()}`;
  }
}

/**
 * Runs a test's Git command through core's driver and returns its trimmed stdout. Core's error
 * keeps only the length of stderr, so a failure here carries Git's own message instead.
 */
export const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const command = yield* explicitBare(cwd, args);
    const result = yield* driver.execute({
      operation: "test.git",
      cwd,
      args: command,
      timeoutMs: 30_000,
      allowNonZeroExit: true,
    });
    if (result.exitCode !== 0) {
      return yield* new TestGitFailed({
        cwd,
        args: command,
        exitCode: result.exitCode,
        stderr: result.stderr,
      });
    }
    return result.stdout.trim();
  });
