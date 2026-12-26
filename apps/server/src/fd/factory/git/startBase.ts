import type { GitCommandError } from "@t3tools/contracts/git";
import type { FactoryBranchSettings } from "@t3tools/contracts/fd/factory";
import {
  type WorkItemRef,
  workItemRefString,
  type WorkItemSummary,
} from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as SourceControlProviderRegistry from "../../../sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import { STATUS_UPSTREAM_REFRESH_ENV } from "../../../vcs/GitVcsDriverCore.ts";
import { workBranchParts } from "../../work-management/index.ts";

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

/** How many parents above an item a start climbs before it refuses. */
const PARENT_LEVELS_MAX = 5;

/** What a start reads of an item and each of its parents. */
export type ParentChainItem = Pick<WorkItemSummary, "ref" | "kind" | "key" | "title" | "parent">;

/** Reads a parent, as Work does; any failure refuses the start as unreadable. */
export type ReadParent = (
  ref: WorkItemRef,
) => Effect.Effect<ParentChainItem, { readonly _tag: string }>;

/**
 * An item with a parent works on its parent's branch, and that branch could not be found, made or
 * pushed. Never answered with the default branch: the work would land there one item at a time.
 */
export class ParentBranchError extends Schema.TaggedError<ParentBranchError>()(
  "ParentBranchError",
  {
    reason: Schema.Literals([
      "unreadable",
      "cycle",
      "too_deep",
      "fetch_failed",
      "create_failed",
      "push_failed",
    ]),
    /** The parent's key, or its id where it could not be read. */
    parent: Schema.String,
    branch: Schema.String,
    remote: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    const problem = (() => {
      switch (this.reason) {
        case "unreadable":
          return `its parent ${this.parent} could not be read`;
        case "cycle":
          return `its parents loop back to ${this.parent}`;
        case "too_deep":
          return `it has more than ${PARENT_LEVELS_MAX} levels of parents (the climb stopped at ${this.parent})`;
        case "fetch_failed":
          return `parent ${this.parent}'s branch could not be fetched${this.remote === undefined ? "" : ` from remote ${this.remote}`}`;
        case "create_failed":
          return `parent ${this.parent}'s branch could not be created`;
        case "push_failed":
          return `parent ${this.parent}'s new branch could not be pushed${this.remote === undefined ? "" : ` to remote ${this.remote}`}`;
      }
    })();
    return `Nothing started: an item with a parent works on its parent's branch ${this.branch}, and ${problem}. It never falls back to the default branch.`;
  }
}

/** `pattern` filled in for `item`, with its key and title slug as `workBranchName` makes them. */
export const parentBranchName = (
  pattern: string,
  item: Pick<WorkItemSummary, "ref" | "kind" | "title">,
) => {
  const { key, slug } = workBranchParts(item);
  return pattern.replaceAll("{key}", key).replaceAll("{slug}", slug);
};

/**
 * The item's parents, the top one first, read with `read`. Refuses a loop, more than
 * `PARENT_LEVELS_MAX` of them, or a parent that cannot be read.
 */
const parentChain = Effect.fn("ProjectStartBase.parentChain")(function* (
  item: ParentChainItem,
  pattern: string,
  read: ReadParent,
) {
  const chain: Array<ParentChainItem> = [];
  const seen = new Set([workItemRefString(item.ref)]);
  let current = item;
  while (current.parent) {
    const ref: WorkItemRef = { sourceId: current.ref.sourceId, itemId: current.parent };
    // Its title is unknown here, so the branch names it as far as the key goes.
    const unread = (reason: ParentBranchError["reason"]) =>
      new ParentBranchError({
        reason,
        parent: current.parent ?? "",
        branch: parentBranchName(pattern, { ref, kind: current.kind, title: "" }),
      });
    if (seen.has(workItemRefString(ref))) return yield* unread("cycle");
    if (chain.length === PARENT_LEVELS_MAX) return yield* unread("too_deep");
    const parent = yield* read(ref).pipe(Effect.mapError(() => unread("unreadable")));
    seen.add(workItemRefString(ref));
    seen.add(workItemRefString(parent.ref));
    chain.unshift(parent);
    current = parent;
  }
  return chain;
});

/** The primary remote, as Git's status reads it: `origin`, else the first. */
const primaryRemote = Effect.fn("ProjectStartBase.primaryRemote")(function* (cwd: string) {
  const remotes = yield* run(cwd, "ProjectStartBase.remotes", ["remote"]);
  const names = remotes.exitCode === 0 ? remotes.stdout.split("\n").filter(Boolean) : [];
  return names.includes("origin") ? "origin" : names[0];
});

/**
 * Parent branches are made one at a time on this server, so of two children started together the
 * second finds the branch the first made. One server owns a T3 home.
 */
const parentBranchLock = Semaphore.makeUnsafe(1);

/**
 * The parent's branch `branch`, freshly fetched: the remote's tip, or the local branch when only
 * it exists or it has commits the remote lacks. When neither exists it is made from `from`,
 * pushed with upstream tracking, and records `from` as its base (`t3-merge-base`); with
 * `make` false it is left unmade and the answer is undefined.
 */
const ensureParentBranch = Effect.fn("ProjectStartBase.ensureParentBranch")(function* (input: {
  readonly cwd: string;
  readonly remote: string;
  readonly parent: string;
  readonly branch: string;
  readonly from: Effect.Effect<string, ProjectStartBaseError, GitVcsDriver.GitVcsDriver>;
  readonly make: boolean;
}) {
  const { cwd, remote, parent, branch } = input;
  const refused = (reason: ParentBranchError["reason"]) =>
    new ParentBranchError({ reason, parent, branch, remote });
  // A Git command that times out or cannot run fails the step it belongs to, like a refusal.
  const step =
    (reason: ParentBranchError["reason"]) =>
    <A, R>(effect: Effect.Effect<A, GitCommandError, R>) =>
      effect.pipe(Effect.catchTags({ GitCommandError: () => Effect.fail(refused(reason)) }));
  const tracking = `refs/remotes/${remote}/${branch}`;
  const local = `refs/heads/${branch}`;
  const listed = yield* run(
    cwd,
    "ProjectStartBase.parentRemote",
    ["ls-remote", "--heads", "--", remote, local],
    120_000,
    STATUS_UPSTREAM_REFRESH_ENV,
  ).pipe(step("fetch_failed"));
  if (listed.exitCode !== 0) return yield* refused("fetch_failed");
  const onRemote = listed.stdout.split("\n").some((line) => line.endsWith(`\t${local}`));
  const localCommit = yield* run(cwd, "ProjectStartBase.parentLocal", [
    "rev-parse",
    "--verify",
    "--quiet",
    `${local}^{commit}`,
  ]).pipe(step("fetch_failed"));
  const onLocal = localCommit.exitCode === 0;
  if (onRemote) {
    const fetched = yield* run(
      cwd,
      "ProjectStartBase.parentFetch",
      ["fetch", "--quiet", "--no-tags", "--", remote, `+${local}:${tracking}`],
      120_000,
      STATUS_UPSTREAM_REFRESH_ENV,
    ).pipe(step("fetch_failed"));
    if (fetched.exitCode !== 0) return yield* refused("fetch_failed");
    if (!onLocal) return tracking;
    // The local branch wins only with commits of its own; one only behind takes the remote's tip.
    const behind = yield* run(cwd, "ProjectStartBase.parentBehind", [
      "merge-base",
      "--is-ancestor",
      local,
      tracking,
    ]).pipe(step("fetch_failed"));
    return behind.exitCode === 0 ? tracking : local;
  }
  if (onLocal) return local;
  if (!input.make) return undefined;

  const from = yield* input.from;
  const created = yield* run(cwd, "ProjectStartBase.parentCreate", [
    "branch",
    "--no-track",
    "--",
    branch,
    from,
  ]).pipe(step("create_failed"));
  if (created.exitCode !== 0) return yield* refused("create_failed");
  // The parent's own pull request targets this base; recorded as a worktree's new branch does.
  const record = (key: string, value: string) =>
    run(cwd, "ProjectStartBase.parentBase", ["config", `branch.${branch}.${key}`, value]).pipe(
      step("create_failed"),
      Effect.flatMap((written) =>
        written.exitCode === 0 ? Effect.void : Effect.fail(refused("create_failed")),
      ),
    );
  const published = Effect.gen(function* () {
    const baseBranch = yield* branchNameOf(cwd, remote, from).pipe(step("create_failed"));
    if (baseBranch !== undefined) {
      yield* record("t3-merge-base", baseBranch);
      if (from.startsWith("refs/remotes/")) yield* record("t3-merge-base-ref", from);
    }
    const pushed = yield* run(
      cwd,
      "ProjectStartBase.parentPush",
      ["push", "--quiet", "--set-upstream", "--", remote, `${local}:${local}`],
      120_000,
    ).pipe(step("push_failed"));
    if (pushed.exitCode !== 0) return yield* refused("push_failed");
  });
  // A branch left only here would be taken for the parent's on the next start, unpushed.
  yield* published.pipe(
    Effect.onError(() =>
      run(cwd, "ProjectStartBase.parentDrop", ["branch", "--delete", "--force", "--", branch]).pipe(
        Effect.ignore,
      ),
    ),
  );
  return tracking;
});

/** The branch `ref` names: its remote branch, its local branch, or the one `HEAD` is on. */
const branchNameOf = Effect.fn("ProjectStartBase.branchNameOf")(function* (
  cwd: string,
  remote: string,
  ref: string,
) {
  const remotePrefix = `refs/remotes/${remote}/`;
  if (ref.startsWith(remotePrefix)) return ref.slice(remotePrefix.length);
  if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length);
  const head = yield* run(cwd, "ProjectStartBase.headBranch", [
    "symbolic-ref",
    "--quiet",
    "--short",
    ref,
  ]);
  const name = head.stdout.trim();
  return head.exitCode === 0 && name.length > 0 ? name : undefined;
});

/**
 * Where an item's new work starts: with no parent, `newWorkBaseRef`; with one, the parent's
 * branch, named by `parentBranchPattern`. Each missing branch up the chain is made from the one
 * above it, the top one from where an item with no parent starts. The ref is also the base the
 * item's new branch records, so its pull request targets the parent's branch.
 */
export const itemWorkBaseRef = Effect.fn("ProjectStartBase.itemWorkBaseRef")(
  function* (input: {
    readonly cwd: string;
    readonly branches: Pick<FactoryBranchSettings, "topLevelStart" | "parentBranchPattern">;
    readonly item: ParentChainItem;
    readonly read: ReadParent;
    /**
     * `existing`, as a repository of a project of several starts: nothing is made, and the
     * deepest branch of the chain that exists answers, else where an item with no parent starts.
     */
    readonly parentBranches?: "make" | "existing";
  }) {
    const topLevel = newWorkBaseRef({
      cwd: input.cwd,
      topLevelStart: input.branches.topLevelStart,
    });
    if (!input.item.parent) return yield* topLevel;
    const chain = yield* parentChain(input.item, input.branches.parentBranchPattern, input.read);
    return yield* parentBranchLock.withPermits(1)(
      Effect.gen(function* () {
        const remote = yield* primaryRemote(input.cwd);
        if (remote === undefined) {
          return yield* new ProjectStartBaseError({
            workspaceRoot: input.cwd,
            reason: "no_remote",
          });
        }
        const make = input.parentBranches !== "existing";
        let from: Effect.Effect<string, ProjectStartBaseError, GitVcsDriver.GitVcsDriver> =
          topLevel;
        let base: string | undefined;
        for (const parent of chain) {
          base =
            (yield* ensureParentBranch({
              cwd: input.cwd,
              remote,
              parent: parent.key,
              branch: parentBranchName(input.branches.parentBranchPattern, parent),
              from,
              make,
            })) ?? base;
          if (base !== undefined) from = Effect.succeed(base);
        }
        return base ?? (yield* topLevel);
      }),
    );
  },
  Effect.catchTags({
    GitCommandError: (cause) =>
      Effect.fail(new ProjectStartBaseError({ workspaceRoot: cause.cwd, reason: "fetch_failed" })),
  }),
);

/** `itemWorkBaseRef` over the services it reads now, for a caller that runs it later. */
export const makeItemWorkBaseRef = Effect.gen(function* () {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const hosts = yield* Effect.serviceOption(
    SourceControlProviderRegistry.SourceControlProviderRegistry,
  );
  return (input: Parameters<typeof itemWorkBaseRef>[0]) =>
    itemWorkBaseRef(input).pipe(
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
