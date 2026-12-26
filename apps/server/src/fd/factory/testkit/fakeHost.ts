/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { type GitRunStackedActionInput } from "@t3tools/contracts/git";
import {
  type ChangeRequest,
  type SourceControlProviderError,
  SourceControlProviderKind,
} from "@t3tools/contracts/sourceControl";
import * as SourceControlProvider from "@t3tools/source-control-core/server/SourceControlProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../../../config.ts";
import * as GitManager from "../../../git/GitManager.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as ProjectSetupScriptRunner from "../../../project/ProjectSetupScriptRunner.ts";
import * as ProviderRegistryMock from "../../../provider/testUtils/providerRegistryMock.ts";
import * as PullRequestService from "../../../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as SourceControlProviderRegistry from "../../../sourceControl/SourceControlProviderRegistry.ts";
import * as TextGeneration from "../../../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../../vcs/VcsProcess.ts";
import { explicitBare } from "./gitCommand.ts";

export const branch = "fd/fd-aaaaaa-add-the-export-button";
export const generated = {
  title: "feat: add an export button",
  body: "## Summary\n- Generated description",
};

/** A change request the fake host reports for a branch, in `repository` (`owner/name`). */
export const changeRequest = (
  number: number,
  title: string,
  options: {
    readonly repository?: string;
    readonly baseRefName?: string;
    readonly headRefName?: string;
  } = {},
): ChangeRequest => ({
  provider: SourceControlProviderKind.make("github"),
  number,
  title,
  url: `https://github.com/${options.repository ?? "acme/widgets"}/pull/${number}`,
  baseRefName: options.baseRefName ?? "main",
  headRefName: options.headRefName ?? branch,
  state: "open",
  updatedAt: Option.none(),
});

interface CreatedChangeRequest {
  readonly baseRefName: string;
  readonly headSelector: string;
  readonly title: string;
  readonly body: string;
}

/**
 * A source control host that keeps its change requests in memory. A created one is recorded with
 * its body file's contents (GitManager removes the file once creation returns) and is open
 * afterwards, as on a real host. `answerCreate` then answers the request, as a host that saved it
 * can still fail to say so.
 */
export const makeFakeHost = (
  open: Array<ChangeRequest>,
  answerCreate: Effect.Effect<void, SourceControlProviderError>,
  options: { readonly repository?: string; readonly firstNumber?: number } = {},
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const created: Array<CreatedChangeRequest> = [];
    /** Each change request's body by number, as the host holds it now; a test can edit it. */
    const bodies = new Map<number, string>();
    const provider: SourceControlProvider.SourceControlProvider["Service"] = {
      kind: SourceControlProviderKind.make("github"),
      listChangeRequests: (input) =>
        Effect.succeed(
          open.filter(
            (pr) =>
              pr.headRefName === SourceControlProvider.sourceBranch(input) &&
              (input.state === "all" || pr.state === input.state),
          ),
        ),
      createChangeRequest: (input) =>
        fileSystem.readFileString(input.bodyFile).pipe(
          Effect.orDie,
          Effect.map((body) => {
            const opened = changeRequest(
              (options.firstNumber ?? 101) + created.length,
              input.title,
              {
                ...(options.repository === undefined ? {} : { repository: options.repository }),
                baseRefName: input.baseRefName,
                headRefName: input.headSelector,
              },
            );
            bodies.set(opened.number, body);
            created.push({
              baseRefName: input.baseRefName,
              headSelector: input.headSelector,
              title: input.title,
              body,
            });
            open.push(opened);
          }),
          Effect.andThen(answerCreate),
        ),
      getDefaultBranch: () => Effect.succeed("main"),
      getChangeRequest: () => Effect.die("unused"),
      getRepositoryCloneUrls: () => Effect.die("unused"),
      createRepository: () => Effect.die("unused"),
      checkoutChangeRequest: () => Effect.die("unused"),
    };
    return { provider, created, open, bodies };
  });

/** Text generation that counts PR content requests; `refuse` fails the action when asked. */
const makeTextGeneration = (mode: "generate" | "refuse") => {
  let prContentRequests = 0;
  const layer = Layer.mock(TextGeneration.TextGeneration)({
    generatePrContent: () =>
      Effect.suspend(() => {
        prContentRequests += 1;
        return mode === "refuse"
          ? Effect.die(new Error("PR content must not be generated when both overrides are given."))
          : Effect.succeed(generated);
      }),
  });
  return { layer, prContentRequests: () => prContentRequests };
};

export const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.flatMap(GitVcsDriver.GitVcsDriver, (driver) =>
    Effect.flatMap(explicitBare(cwd, args), (args) =>
      driver.execute({ operation: "test.git", cwd, args, timeoutMs: 30_000 }),
    ),
  ).pipe(Effect.map((result) => result.stdout.trim()));

/** A repository whose `main` and feature branch are both pushed to a bare remote. */
const pushedBranch = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repo = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-pr-repo-" });
  const remote = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-pr-remote-" });
  yield* git(remote, ["init", "--bare"]);
  yield* git(repo, ["init", "--initial-branch=main"]);
  yield* git(repo, ["config", "user.name", "Ada Lovelace"]);
  yield* git(repo, ["config", "user.email", "ada@example.com"]);
  yield* fileSystem.writeFileString(path.join(repo, "README.md"), "hello\n");
  yield* git(repo, ["add", "README.md"]);
  yield* git(repo, ["commit", "-m", "chore: initial commit"]);
  yield* git(repo, ["remote", "add", "origin", remote]);
  yield* git(repo, ["push", "-u", "origin", "main"]);
  yield* git(repo, ["checkout", "-b", branch]);
  yield* fileSystem.writeFileString(path.join(repo, "export.txt"), "export\n");
  yield* git(repo, ["add", "export.txt"]);
  yield* git(repo, ["commit", "-m", "feat: add the export button"]);
  yield* git(repo, ["push", "-u", "origin", branch]);
  return repo;
});

/** GitManager over the fake host and text generation, as the server composes it otherwise. */
export const setup = (options: {
  readonly generation: "generate" | "refuse";
  readonly open?: ReadonlyArray<ChangeRequest>;
  readonly answerCreate?: Effect.Effect<void, SourceControlProviderError>;
}) =>
  Effect.gen(function* () {
    const repo = yield* pushedBranch;
    const host = yield* makeFakeHost(
      [...(options.open ?? [])],
      options.answerCreate ?? Effect.void,
    );
    const textGeneration = makeTextGeneration(options.generation);
    const stores = yield* Layer.build(
      Layer.merge(ProjectionStore.layer, ProjectStore.layer).pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory),
      ),
    );
    const manager = yield* GitManager.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          textGeneration.layer,
          ProviderRegistryMock.layer(),
          Layer.mock(PullRequestService.PullRequestService)({ pollsChecks: () => false }),
          Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
            runForThread: () => Effect.succeed({ status: "no-script" as const }),
          }),
          Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
            resolveLink: () => Effect.undefined,
            get: () => Effect.succeed(host.provider),
            resolve: () => Effect.succeed(host.provider),
            resolveHandle: () => Effect.succeed({ provider: host.provider, context: null }),
          }),
          ServerSettings.layerTest(),
        ),
      ),
      Effect.provideContext(stores),
    );
    const run = (
      input: { readonly action: "create_pr" | "commit_push_pr" } & Pick<
        GitRunStackedActionInput,
        "prTitle" | "prBody"
      >,
    ) =>
      manager.runStackedAction({
        actionId: "action-1",
        cwd: repo,
        ...(input.action === "commit_push_pr"
          ? { commitMessage: "feat: add the export menu" }
          : {}),
        ...input,
      });
    return { repo, host, run, prContentRequests: textGeneration.prContentRequests };
  });

export const base = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fd-factory-pr-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(NodeCrypto.layer),
  Layer.provideMerge(NodeServices.layer),
);
