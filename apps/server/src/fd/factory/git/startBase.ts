import type { FactoryBranchSettings } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as SourceControlProviderRegistry from "../../../sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import { STATUS_UPSTREAM_REFRESH_ENV } from "../../../vcs/GitVcsDriverCore.ts";

const run = (
  cwd: string,
  operation: string,
  args: ReadonlyArray<string>,
  timeoutMs = 30_000,
  env?: NodeJS.ProcessEnv,
) =>
  Effect.flatMap(GitVcsDriver.GitVcsDriver, (git) =>
    git.execute({
      operation,
      cwd,
      args,
      allowNonZeroExit: true,
      timeoutMs,
      ...(env !== undefined ? { env } : {}),
    }),
  );

/**
 * The remote-tracking ref of the branch the checkout at `cwd` tracks, freshly fetched; undefined
 * when the checkout is on no branch, tracks no remote branch, or the fetch fails. The checkout
 * itself is never changed.
 */
export const fetchedUpstream = Effect.fn("FactoryStartBase.fetchedUpstream")(
  function* (cwd: string) {
    const head = yield* run(cwd, "FactoryStartBase.head", ["symbolic-ref", "--quiet", "HEAD"]);
    if (head.exitCode !== 0) return undefined;
    const tracking = yield* run(cwd, "FactoryStartBase.upstream", [
      "for-each-ref",
      "--format=%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)",
      head.stdout.trim(),
    ]);
    const [upstream = "", remote = "", remoteRef = ""] = tracking.stdout.trim().split("\0");
    // An upstream on a local branch (remote ".") has nothing to fetch.
    if (tracking.exitCode !== 0 || !upstream.startsWith("refs/remotes/") || !remote || !remoteRef) {
      return undefined;
    }
    const fetched = yield* run(
      cwd,
      "FactoryStartBase.fetch",
      ["fetch", "--quiet", "--no-tags", "--", remote, `+${remoteRef}:${upstream}`],
      120_000,
      STATUS_UPSTREAM_REFRESH_ENV,
    );
    return fetched.exitCode === 0 ? upstream : undefined;
  },
  Effect.catchTags({ GitCommandError: () => Effect.undefined }),
);

/**
 * The ref a new delivery's worktree starts from: the remote branch the checkout's branch tracks,
 * freshly fetched, when the checkout is only behind it, so a delivery started after a merge on the
 * host builds on that merge. `HEAD` when the checkout has commits of its own, tracks no remote
 * branch, or the fetch fails. The checkout itself is never changed.
 */
export const deliveryBaseRef = Effect.fn("FactoryStartBase.deliveryBaseRef")(
  function* (cwd: string) {
    const upstream = yield* fetchedUpstream(cwd);
    if (upstream === undefined) return "HEAD";
    const commits = yield* run(cwd, "FactoryStartBase.commits", [
      "rev-parse",
      "HEAD^{commit}",
      `${upstream}^{commit}`,
    ]);
    const [headCommit, upstreamCommit] = commits.stdout.trim().split("\n");
    if (commits.exitCode !== 0 || headCommit === upstreamCommit) return "HEAD";
    const behind = yield* run(cwd, "FactoryStartBase.behind", [
      "merge-base",
      "--is-ancestor",
      "HEAD",
      upstream,
    ]);
    return behind.exitCode === 0 ? upstream : "HEAD";
  },
  Effect.catchTags({ GitCommandError: () => Effect.succeed("HEAD") }),
);

const TOP_LEVEL_START_SETTING = 'Settings → Factory → Branches → "Top-level items start from"';

/**
 * New work starts from the default branch, and it could not be found or fetched. Never answered
 * with the checkout instead: that is the setting's other value, which only the owner chooses.
 */
export class ProjectStartBaseError extends Schema.TaggedError<ProjectStartBaseError>()(
  "ProjectStartBaseError",
  {
    workspaceRoot: Schema.String,
    reason: Schema.Literals(["no_remote", "no_default_branch", "fetch_failed"]),
    remote: Schema.optionalKey(Schema.String),
    branch: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    const problem =
      this.reason === "no_remote"
        ? `the repository at ${this.workspaceRoot} has no Git remote to find it on`
        : this.reason === "no_default_branch"
          ? `neither the host nor remote ${this.remote} names one for the repository at ${this.workspaceRoot}`
          : `${this.branch === undefined ? "it" : `branch ${this.branch}`} could not be fetched${this.remote === undefined ? "" : ` from remote ${this.remote}`} for the repository at ${this.workspaceRoot}`;
    return `Nothing started: new work starts from the default branch, and ${problem}. Fix the remote, or set ${TOP_LEVEL_START_SETTING} to the project's checkout.`;
  }
}

/** The branch the remote's `HEAD` points at, asked of the remote itself. */
const remoteHeadBranch = Effect.fn("ProjectStartBase.remoteHead")(function* (
  cwd: string,
  remote: string,
) {
  const listed = yield* run(
    cwd,
    "ProjectStartBase.remoteHead",
    ["ls-remote", "--symref", "--", remote, "HEAD"],
    120_000,
    STATUS_UPSTREAM_REFRESH_ENV,
  );
  if (listed.exitCode !== 0) return { reachable: false } as const;
  const symref = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(listed.stdout);
  return { reachable: true, branch: symref?.[1] } as const;
});

/**
 * The remote default branch, freshly fetched: the one the host names where it names one,
 * otherwise the one the remote's `HEAD` points at. The checkout itself is never changed.
 */
const defaultBranchBaseRef = Effect.fn("ProjectStartBase.defaultBranch")(
  function* (cwd: string) {
    const refused = (
      reason: ProjectStartBaseError["reason"],
      detail: { readonly remote?: string; readonly branch?: string } = {},
    ) => new ProjectStartBaseError({ workspaceRoot: cwd, reason, ...detail });
    // The primary remote, as Git's status reads it: `origin`, else the first.
    const remotes = yield* run(cwd, "ProjectStartBase.remotes", ["remote"]);
    const names = remotes.exitCode === 0 ? remotes.stdout.split("\n").filter(Boolean) : [];
    const remote = names.includes("origin") ? "origin" : names[0];
    if (remote === undefined) return yield* refused("no_remote");
    const hosts = yield* Effect.serviceOption(
      SourceControlProviderRegistry.SourceControlProviderRegistry,
    );
    // A repository on no host this server knows has no provider: its remote's HEAD decides.
    const hosted = Option.isNone(hosts)
      ? null
      : yield* hosts.value.resolve({ cwd }).pipe(
          Effect.flatMap((provider) => provider.getDefaultBranch({ cwd })),
          Effect.orElseSucceed(() => null),
        );
    let branch = hosted ?? undefined;
    if (branch === undefined) {
      const head = yield* remoteHeadBranch(cwd, remote);
      if (!head.reachable) return yield* refused("fetch_failed", { remote });
      branch = head.branch;
    }
    if (branch === undefined) return yield* refused("no_default_branch", { remote });
    const tracking = `refs/remotes/${remote}/${branch}`;
    const fetched = yield* run(
      cwd,
      "ProjectStartBase.fetch",
      ["fetch", "--quiet", "--no-tags", "--", remote, `+refs/heads/${branch}:${tracking}`],
      120_000,
      STATUS_UPSTREAM_REFRESH_ENV,
    );
    if (fetched.exitCode !== 0) return yield* refused("fetch_failed", { remote, branch });
    return tracking;
  },
  Effect.catchTags({
    GitCommandError: (cause) =>
      Effect.fail(new ProjectStartBaseError({ workspaceRoot: cause.cwd, reason: "fetch_failed" })),
  }),
);

/**
 * Where new work with no parent starts in the project checkout at `cwd`, as a Factory delivery
 * and a Work implement or plan thread both ask it: `default` starts from the remote default
 * branch (`defaultBranchBaseRef`), `checkout` from what the checkout has (`deliveryBaseRef`).
 * The ref is also the base the new branch records, so its pull request targets it.
 */
export const newWorkBaseRef = (input: {
  readonly cwd: string;
  readonly topLevelStart: FactoryBranchSettings["topLevelStart"];
}) =>
  input.topLevelStart === "checkout" ? deliveryBaseRef(input.cwd) : defaultBranchBaseRef(input.cwd);

/**
 * `newWorkBaseRef` over the services it reads now, for a caller that runs it later: the host's
 * answer comes from the source control registry when the server provides one.
 */
export const makeNewWorkBaseRef = Effect.gen(function* () {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const hosts = yield* Effect.serviceOption(
    SourceControlProviderRegistry.SourceControlProviderRegistry,
  );
  return (input: Parameters<typeof newWorkBaseRef>[0]) =>
    newWorkBaseRef(input).pipe(
      (base) =>
        Option.isSome(hosts)
          ? Effect.provideService(
              base,
              SourceControlProviderRegistry.SourceControlProviderRegistry,
              hosts.value,
            )
          : base,
      Effect.provideService(GitVcsDriver.GitVcsDriver, git),
    );
});
