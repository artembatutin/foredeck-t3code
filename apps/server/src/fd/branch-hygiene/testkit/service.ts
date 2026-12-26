/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../../../config.ts";
import * as GitWorkflowService from "../../../git/GitWorkflowService.ts";
import type { ProjectRow } from "../../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import { BranchClaims, type BranchClaim } from "../BranchClaims.ts";
import * as BranchHygiene from "../BranchHygiene.ts";
import { type OpenPullRequest, OpenPullRequests } from "../OpenPullRequests.ts";
import { makeScratchRepository } from "./scratchRepository.ts";

type Snapshot = Effect.Success<
  ReturnType<ProjectionStore.ProjectionStoreV2["Service"]["getShellSnapshot"]>
>;

export const projectId = ProjectId.make("project-branches");

/** What the fakes around the service answer; a test changes it before or between calls. */
export interface World {
  open: ReadonlyArray<Pick<OpenPullRequest, "head"> & Partial<OpenPullRequest>>;
  knowledge: "known" | "unsupported" | "unreadable";
  claims: ReadonlyArray<Partial<BranchClaim> & Pick<BranchClaim, "branch" | "status">>;
  proposeAfterDays: number | null;
  threads: ReadonlyArray<{
    readonly branch?: string;
    readonly worktreePath?: string;
    readonly working?: boolean;
    readonly settled?: boolean;
  }>;
  patterns: ReadonlyArray<string> | null;
  /** Makes Git answer as a version before 2.41, which cannot count in `for-each-ref`. */
  oldGit: boolean;
  /** Every Git command the service ran. */
  readonly ran: Array<ReadonlyArray<string>>;
}

const layerOf = (
  root: string,
  world: World,
  trackedFolders: ReadonlyArray<{ readonly name: string; readonly path: string }> = [],
) => {
  const project = { projectId, workspaceRoot: root, trackedFolders } as unknown as ProjectRow;
  const reads = Layer.mergeAll(
    Layer.mock(ProjectStore.ProjectStoreV2)({
      get: (id) => Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
      list: () => Effect.succeed([project]),
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getShellSnapshot: () =>
        Effect.succeed({
          threads: world.threads.map((thread, index) => ({
            id: `thread-${index}`,
            title: `Thread ${index}`,
            projectId,
            branch: thread.branch ?? null,
            worktreePath: thread.worktreePath ?? null,
            activeRunId: thread.working === true ? "run" : null,
            settledOverride: thread.settled === true ? "settled" : null,
            settledAt: null,
          })),
          archivedThreads: [],
        } as unknown as Snapshot),
    }),
    Layer.succeed(OpenPullRequests, {
      read: () =>
        Effect.succeed({
          knowledge: world.knowledge,
          open: world.open.map((one) => ({ title: "#1", url: "u", base: "main", ...one })),
        }),
    }),
    Layer.succeed(BranchClaims, {
      read: () =>
        Effect.succeed({
          proposeAfterDays: world.proposeAfterDays,
          claims: world.claims.map((claim, index) => ({
            id: `delivery-${index}`,
            label: `item-${index}`,
            workKey: `item-${index}`,
            worktreePath: null,
            endedAt: claim.status === "active" ? null : "2026-01-01T00:00:00.000Z",
            ...claim,
          })),
        }),
    }),
    ServerSettings.layerTest(
      world.patterns === null ? {} : { branchProtection: { patterns: world.patterns } },
    ),
  );
  const driver = Layer.effect(
    GitVcsDriver.GitVcsDriver,
    Effect.map(GitVcsDriver.GitVcsDriver, (git) =>
      GitVcsDriver.GitVcsDriver.of({
        ...git,
        execute: (input) => {
          world.ran.push(input.args);
          return world.oldGit && input.args.some((arg) => arg.includes("ahead-behind"))
            ? git.execute({ ...input, args: ["for-each-ref", "--format=%(no-such-field)"] })
            : git.execute(input);
        },
      }),
    ),
  ).pipe(Layer.provide(GitVcsDriver.layer));
  const workflow = Layer.effect(
    GitWorkflowService.GitWorkflowService,
    Effect.map(GitVcsDriver.GitVcsDriver, (git) =>
      GitWorkflowService.GitWorkflowService.of({
        removeWorktree: git.removeWorktree,
      } as GitWorkflowService.GitWorkflowService["Service"]),
    ),
  );
  return BranchHygiene.layer.pipe(
    Layer.provideMerge(reads),
    Layer.provide(workflow),
    Layer.provide(driver),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "fd-branch-hygiene-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
};

const emptyWorld = (initial: Partial<World>): World => ({
  open: [],
  knowledge: "known",
  claims: [],
  proposeAfterDays: null,
  threads: [],
  patterns: null,
  oldGit: false,
  ran: [],
  ...initial,
});

/**
 * Runs `body` with the service over a project folder that is no repository and tracks two
 * scratch repositories, `api` and `web`, each with its own bare origin.
 */
export const withTwoRepositories = <A, E>(
  body: (input: {
    readonly api: Effect.Success<typeof makeScratchRepository>;
    readonly web: Effect.Success<typeof makeScratchRepository>;
    readonly world: World;
    readonly service: BranchHygiene.BranchHygiene["Service"];
  }) => Effect.Effect<A, E>,
  initial: Partial<World> = {},
) =>
  Effect.gen(function* () {
    const api = yield* makeScratchRepository;
    const web = yield* makeScratchRepository;
    const world = emptyWorld(initial);
    const tracked = [
      { name: "api", path: api.root },
      { name: "web", path: web.root },
    ];
    return yield* Effect.flatMap(BranchHygiene.BranchHygiene, (service) =>
      body({ api, web, world, service }),
    ).pipe(Effect.provide(layerOf(api.folder, world, tracked)));
  }).pipe(Effect.scoped);

/** Runs `body` with the service over a scratch repository. */
export const withBranches = <A, E>(
  body: (input: {
    readonly repo: Effect.Success<typeof makeScratchRepository>;
    readonly world: World;
    readonly service: BranchHygiene.BranchHygiene["Service"];
  }) => Effect.Effect<A, E>,
  initial: Partial<World> = {},
) =>
  Effect.gen(function* () {
    const repo = yield* makeScratchRepository;
    const world = emptyWorld(initial);
    return yield* Effect.flatMap(BranchHygiene.BranchHygiene, (service) =>
      body({ repo, world, service }),
    ).pipe(Effect.provide(layerOf(repo.root, world)));
  }).pipe(Effect.scoped);
