import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";

const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,40}$/i;
const FACTORY_PATH = "apps/server/src/fd/factory";

const AppPackageMetadata = Schema.Struct({ t3codeCommitHash: Schema.optional(Schema.String) });
const decodeAppPackageMetadata = Schema.decodeEffect(Schema.fromJsonString(AppPackageMetadata));

/**
 * The commit this server was built from: the `t3codeCommitHash` the desktop build writes into the
 * app's package.json (as DesktopAppIdentity reads it), from the nearest one above `from`. None in a
 * dev server or a build without one.
 */
export const readBuildCommit = Effect.fn("FactoryBuildBehind.readBuildCommit")(function* (
  from: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let directory = path.resolve(from);
  while (true) {
    const raw = yield* fileSystem
      .readFileString(path.join(directory, "package.json"))
      .pipe(Effect.option);
    if (Option.isSome(raw)) {
      const hash = yield* decodeAppPackageMetadata(raw.value).pipe(
        Effect.map((parsed) => parsed.t3codeCommitHash?.trim()),
        Effect.orElseSucceed(() => undefined),
      );
      if (hash !== undefined && COMMIT_HASH_PATTERN.test(hash)) return Option.some(hash);
    }
    const parent = path.dirname(directory);
    if (parent === directory) return Option.none<string>();
    directory = parent;
  }
});

/**
 * How many commits on the base branch the checkout at `cwd` tracks, as last fetched, change
 * Factory's server code since `buildCommit`. Zero when the build commit is unknown, the checkout
 * tracks no remote branch, or the commit is not in its history (another repository). Never fetches.
 */
export const factoryChangesBehind = Effect.fn("FactoryBuildBehind.factoryChangesBehind")(
  function* (cwd: string, buildCommit: Option.Option<string>) {
    if (Option.isNone(buildCommit) || !COMMIT_HASH_PATTERN.test(buildCommit.value)) return 0;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const counted = yield* git.execute({
      operation: "FactoryBuildBehind.count",
      cwd,
      args: [
        "rev-list",
        "--count",
        `${buildCommit.value}^{commit}..@{upstream}`,
        "--",
        FACTORY_PATH,
      ],
      allowNonZeroExit: true,
      timeoutMs: 30_000,
    });
    const count = Number.parseInt(counted.stdout.trim(), 10);
    return counted.exitCode === 0 && Number.isFinite(count) ? count : 0;
  },
  Effect.catchTags({ GitCommandError: () => Effect.succeed(0) }),
);

/** How far the running server's build is behind a project's base branch in Factory changes. */
export class FactoryBuildBehind extends Context.Service<
  FactoryBuildBehind,
  {
    /** Factory changes on the project's base branch the running build lacks; cached per project. */
    readonly get: (projectId: ProjectId) => Effect.Effect<number>;
  }
>()("t3/fd/factory/FactoryBuildBehind") {}

const CACHE_TTL = Duration.minutes(5);

const make = Effect.gen(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const buildCommit = yield* Effect.cached(
    readBuildCommit(import.meta.dirname).pipe(Effect.provide(services)),
  );
  const lookup = Effect.fn("FactoryBuildBehind.lookup")(
    function* (projectId: ProjectId) {
      const built = yield* buildCommit;
      if (Option.isNone(built)) return 0;
      const project = Option.getOrUndefined(yield* projects.get(projectId));
      if (project === undefined) return 0;
      return yield* factoryChangesBehind(project.workspaceRoot, built).pipe(
        Effect.provideService(GitVcsDriver.GitVcsDriver, git),
      );
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("factory could not compare the build with main", cause).pipe(Effect.as(0)),
    ),
  );
  const cache = yield* Cache.make({ capacity: 256, timeToLive: CACHE_TTL, lookup });
  return FactoryBuildBehind.of({
    get: Effect.fn("FactoryBuildBehind.get")((projectId) => Cache.get(cache, projectId)),
  });
});

export const layer = Layer.effect(FactoryBuildBehind, make);
