import * as Effect from "effect/Effect";

import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";

/**
 * The ref a new delivery's worktree starts from: the remote branch the checkout's branch tracks,
 * freshly fetched, when the checkout is only behind it, so a delivery started after a merge on the
 * host builds on that merge. `HEAD` when the checkout has commits of its own, tracks no remote
 * branch, or the fetch fails. The checkout itself is never changed.
 */
export const deliveryBaseRef = Effect.fn("FactoryStartBase.deliveryBaseRef")(
  function* (cwd: string) {
    const git = yield* GitVcsDriver.GitVcsDriver;
    const run = (operation: string, args: ReadonlyArray<string>, timeoutMs = 30_000) =>
      git.execute({ operation, cwd, args, allowNonZeroExit: true, timeoutMs });

    const head = yield* run("FactoryStartBase.head", ["symbolic-ref", "--quiet", "HEAD"]);
    if (head.exitCode !== 0) return "HEAD";
    const tracking = yield* run("FactoryStartBase.upstream", [
      "for-each-ref",
      "--format=%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)",
      head.stdout.trim(),
    ]);
    const [upstream = "", remote = "", remoteRef = ""] = tracking.stdout.trim().split("\0");
    // An upstream on a local branch (remote ".") has nothing to fetch.
    if (tracking.exitCode !== 0 || !upstream.startsWith("refs/remotes/") || !remote || !remoteRef) {
      return "HEAD";
    }
    const fetched = yield* run(
      "FactoryStartBase.fetch",
      ["fetch", "--quiet", "--no-tags", "--", remote, `+${remoteRef}:${upstream}`],
      120_000,
    );
    if (fetched.exitCode !== 0) return "HEAD";
    const commits = yield* run("FactoryStartBase.commits", [
      "rev-parse",
      "HEAD^{commit}",
      `${upstream}^{commit}`,
    ]);
    const [headCommit, upstreamCommit] = commits.stdout.trim().split("\n");
    if (commits.exitCode !== 0 || headCommit === upstreamCommit) return "HEAD";
    const behind = yield* run("FactoryStartBase.behind", [
      "merge-base",
      "--is-ancestor",
      "HEAD",
      upstream,
    ]);
    return behind.exitCode === 0 ? upstream : "HEAD";
  },
  Effect.catchTags({ GitCommandError: () => Effect.succeed("HEAD") }),
);
