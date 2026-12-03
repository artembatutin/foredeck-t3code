import * as Effect from "effect/Effect";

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
