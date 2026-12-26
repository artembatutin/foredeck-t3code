import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type BranchEntry,
  type BranchFetchInput,
  type BranchHygieneError,
  type BranchKeepReason,
  type BranchListInput,
  type BranchListResult,
  type BranchProjectInput,
  type BranchRestoreInput,
  type BranchScope,
  type BranchUse,
  type CleanupOutcome,
  type CleanupPreview,
  type CleanupProposal,
  type CleanupRemoveInput,
  type CleanupRemoveResult,
  type CleanupTarget,
  type WorktreeEntry,
  type WorktreeListResult,
} from "@t3tools/contracts/fd/branch-hygiene";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as GitWorkflowService from "../../git/GitWorkflowService.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { BranchClaims, type BranchClaim } from "./BranchClaims.ts";
import { type CheckoutThread, readCheckoutThreads, resolvedPath, runsIn } from "./checkoutUse.ts";
import { OpenPullRequests, type OpenPullRequestsRead } from "./OpenPullRequests.ts";
import { holding, matchesBranchPattern, type RefRow, type WorktreeRow } from "./refs.ts";
import {
  hygieneError,
  openRepository,
  readGit,
  readRefs,
  readUnpushedTips,
  readWorktrees,
  readWorktreeState,
  type Repository,
  restoreHalfRemoved,
  UNATTENDED,
  withDivergence,
  type WorktreeState,
} from "./repository.ts";

const PUSH_TIMEOUT_MS = 5 * 60_000;
/** A listing shows branches without pull requests rather than wait longer for the host. */
const LIST_PULL_REQUESTS_TIMEOUT = Duration.seconds(10);
/** Ref listings kept for paging; only a remote with thousands of branches is slow to read again. */
const REF_CACHE_MAX = 8;
/** The uses shown for one branch. */
const USES_MAX = 6;
const DAY_MS = 24 * 60 * 60_000;

export type BranchTarget = Extract<CleanupTarget, { readonly kind: "branch" }>;

/** One of a project's repositories: its tracked folder's name, absent for the project's own. */
export interface ProjectRepository {
  readonly name: string | undefined;
  readonly root: string;
}

export interface RemoveOptions {
  /**
   * Tips a host merged by squash or rebase, whose commits the base never holds as such. A branch
   * at one of them counts as merged.
   */
  readonly mergedHeads?: ReadonlySet<string>;
}

/**
 * A project's branches and worktrees: what is there, what may go, and its removal. Every removal
 * is judged again on fresh reads, so a list someone looked at earlier never decides it.
 */
export class BranchHygiene extends Context.Service<
  BranchHygiene,
  {
    readonly list: (input: BranchListInput) => Effect.Effect<BranchListResult, BranchHygieneError>;
    readonly worktrees: (
      input: BranchProjectInput,
    ) => Effect.Effect<WorktreeListResult, BranchHygieneError>;
    /** What cleaning up merged work would remove, and what it would only propose. Removes nothing. */
    readonly preview: (
      input: BranchProjectInput,
    ) => Effect.Effect<CleanupPreview, BranchHygieneError>;
    /**
     * The repositories the other methods cover: the project's own folder when it is one, then
     * each tracked folder that is a Git repository.
     */
    readonly repositories: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<ProjectRepository>, BranchHygieneError>;
    /**
     * Where the named branches point, here and on the repository's own remote as last fetched. In
     * `repository`, by its name, else in the project's own folder.
     */
    readonly tips: (input: {
      readonly projectId: ProjectId;
      readonly repository?: string | undefined;
      readonly names: ReadonlyArray<string>;
    }) => Effect.Effect<ReadonlyArray<BranchTarget>, BranchHygieneError>;
    readonly fetch: (input: BranchFetchInput) => Effect.Effect<void, BranchHygieneError>;
    readonly remove: (
      input: CleanupRemoveInput,
      options?: RemoveOptions,
    ) => Effect.Effect<CleanupRemoveResult, BranchHygieneError>;
    readonly restore: (input: BranchRestoreInput) => Effect.Effect<void, BranchHygieneError>;
  }
>()("t3/fd/branch-hygiene/BranchHygiene") {}

interface Located extends WorktreeRow {
  /** The path with its links resolved. */
  readonly root: string;
  readonly main: boolean;
}

/** Everything that decides whether something may go, read together. */
interface Facts {
  /** The repository's name, absent for the project's own folder. */
  readonly name: string | undefined;
  readonly repository: Repository;
  readonly patterns: ReadonlyArray<string>;
  readonly pullRequests: OpenPullRequestsRead;
  readonly claims: ReadonlyArray<BranchClaim>;
  readonly proposeAfterDays: number | null;
  readonly threads: ReadonlyArray<CheckoutThread>;
  readonly worktrees: ReadonlyArray<Located>;
  readonly unpushed: ReadonlySet<string>;
}

interface Candidate {
  /** The repository's name, absent for the project's own folder. */
  readonly repository: string | undefined;
  readonly scope: BranchScope;
  readonly remote: string | null;
  readonly name: string;
  readonly row: RefRow;
}

const prefixOf = (scope: BranchScope, remote: string | null) =>
  scope === "local" ? "refs/heads/" : `refs/remotes/${remote}/`;

const candidatesOf = (
  repository: string | undefined,
  scope: BranchScope,
  remote: string | null,
  rows: ReadonlyArray<RefRow>,
): ReadonlyArray<Candidate> => {
  const prefix = prefixOf(scope, remote);
  return rows.map((row) => ({
    repository,
    scope,
    remote,
    name: row.ref.slice(prefix.length),
    row,
  }));
};

/** The repository's name as a target or entry carries it: none for the project's own folder. */
const named = (repository: string | undefined) => (repository === undefined ? {} : { repository });

const targetOf = ({ repository, scope, remote, name, row }: Candidate): BranchTarget => ({
  kind: "branch",
  ...named(repository),
  scope,
  remote,
  name,
  sha: row.sha,
});

/** A pattern without a wildcard names one branch, which nothing overrides. */
const protects = (facts: Facts, name: string, merged: boolean) => {
  const matching = facts.patterns.filter((pattern) => matchesBranchPattern(pattern, name));
  if (matching.length === 0) return false;
  if (matching.some((pattern) => !pattern.includes("*"))) return true;
  // A parent item's branch is named like a release (`release/<key>`), and would stay forever.
  const made = facts.claims.filter((claim) => claim.branch === name);
  return !(merged && made.length > 0 && made.every(({ status }) => status !== "active"));
};

/** Why a branch stays, refusals before what a confirmation lifts. `freed` worktrees are gone. */
const branchReasons = (
  facts: Facts,
  candidate: Candidate,
  merged: boolean,
  freed: ReadonlySet<string> = new Set(),
): ReadonlyArray<BranchKeepReason> => {
  const { repository, pullRequests, claims, threads, worktrees, unpushed } = facts;
  const { scope, remote, name, row } = candidate;
  const reasons: BranchKeepReason[] = [];
  const add = (reason: BranchKeepReason, holds: boolean) => {
    if (holds) reasons.push(reason);
  };
  add("default_branch", name === repository.base.name);
  add("protected", protects(facts, name, merged));
  add(
    "other_remote",
    scope === "remote" && (remote !== repository.own || !repository.ownDeletable),
  );
  add(
    "checked_out",
    worktrees.some((worktree) => worktree.branch === name && !freed.has(worktree.root)),
  );
  add(
    "open_pull_request",
    pullRequests.open.some(({ head, base }) => head === name || base === name),
  );
  add("pull_requests_unreadable", pullRequests.knowledge === "unreadable");
  add(
    "active_delivery",
    claims.some((claim) => claim.branch === name && claim.status === "active"),
  );
  add("unmerged", !merged);
  add("unpushed", !merged && scope === "local" && unpushed.has(row.sha));
  add("pull_requests_unsupported", scope === "remote" && pullRequests.knowledge === "unsupported");
  add(
    "open_thread",
    threads.some((thread) => thread.branch === name && thread.open),
  );
  return reasons;
};

const branchUses = (facts: Facts, name: string): ReadonlyArray<BranchUse> =>
  [
    ...facts.worktrees
      .filter((worktree) => worktree.branch === name)
      .map(({ path }): BranchUse => ({ kind: "worktree", label: path, id: path, active: true })),
    ...facts.pullRequests.open
      .filter(({ head, base }) => head === name || base === name)
      .map(({ title, url }): BranchUse => ({
        kind: "pull_request",
        label: title,
        id: url,
        active: true,
      })),
    ...facts.claims.filter((claim) => claim.branch === name).map(claimUse),
    ...facts.threads.filter((thread) => thread.branch === name).map(threadUse),
  ]
    .toSorted((left, right) => Number(right.active) - Number(left.active))
    .slice(0, USES_MAX);

const claimUse = ({ id, label, status }: BranchClaim): BranchUse => ({
  kind: "delivery",
  label,
  id,
  active: status === "active",
});

const threadUse = ({ threadId, title, working, open }: CheckoutThread): BranchUse => ({
  kind: "thread",
  label: title,
  id: threadId,
  active: working || open,
});

const make = Effect.gen(function* () {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const workflow = yield* GitWorkflowService.GitWorkflowService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const openPullRequests = yield* OpenPullRequests;
  const branchClaims = yield* BranchClaims;
  const path = yield* Path.Path;
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof readCheckoutThreads>>>();
  const locks = yield* KeyedLock.make<string>();
  const refCache = new Map<string, { readonly stamp: string; rows: ReadonlyArray<RefRow> }>();

  const repositories: BranchHygiene["Service"]["repositories"] = Effect.fn(
    "BranchHygiene.repositories",
  )(function* (projectId) {
    const project = yield* projects
      .get(projectId)
      .pipe(Effect.mapError(() => hygieneError("unavailable")));
    if (Option.isNone(project)) return yield* hygieneError("project_missing");
    const { workspaceRoot, trackedFolders } = project.value;
    const own = path.resolve(workspaceRoot);
    const seen = new Set<string>();
    return [
      { name: undefined, root: workspaceRoot },
      ...trackedFolders.flatMap((folder) => {
        // A name is how a caller picks the repository, so a second one with it is left out.
        if (path.resolve(folder.path) === own || seen.has(folder.name)) return [];
        seen.add(folder.name);
        return [{ name: folder.name, root: folder.path }];
      }),
    ];
  });

  /** The repository by its name, or the project's own folder. */
  const open = Effect.fn("BranchHygiene.open")(function* (
    projectId: ProjectId,
    name?: string | undefined,
  ) {
    const found = (yield* repositories(projectId)).find((one) => one.name === name);
    if (found === undefined) return yield* hygieneError("not_a_repository");
    return yield* openRepository(git, found.root);
  });

  /**
   * The project's repositories that open, or only the one named. The project's own folder may be
   * no repository when it tracks some; a tracked folder that does not open is left out.
   */
  const openAll = Effect.fn("BranchHygiene.openAll")(function* (
    projectId: ProjectId,
    only?: string | undefined,
  ) {
    const all = yield* repositories(projectId);
    if (only !== undefined || all.length === 1) {
      return [{ name: only, repository: yield* open(projectId, only) }];
    }
    const opened = yield* Effect.forEach(
      all,
      ({ name, root }) =>
        openRepository(git, root).pipe(
          Effect.map((repository) => [{ name, repository }]),
          Effect.catch((error) =>
            Effect.logDebug("a project folder is no repository to clean up", {
              repository: name ?? "",
              code: error.code,
            }).pipe(Effect.as([])),
          ),
        ),
      { concurrency: 4 },
    );
    const found = opened.flat();
    return found.length === 0 ? yield* hygieneError("not_a_repository") : found;
  });

  /** Refs with divergence, read again only when a ref or the base moved. */
  const cachedRefs = Effect.fnUntraced(function* (repository: Repository, prefix: string) {
    const key = `${repository.root}\0${prefix}`;
    const stamp = `${repository.base.sha}\n${yield* readGit(git, repository.root, [
      "for-each-ref",
      "--format=%(refname) %(objectname)",
      prefix,
    ])}`;
    const known = refCache.get(key);
    if (known?.stamp === stamp) return known.rows;
    const rows = yield* readRefs(git, repository, prefix);
    refCache.delete(key);
    refCache.set(key, { stamp, rows });
    for (const oldest of refCache.keys()) {
      if (refCache.size <= REF_CACHE_MAX) break;
      refCache.delete(oldest);
    }
    return rows;
  });

  const locate = Effect.fnUntraced(function* (rows: ReadonlyArray<WorktreeRow>) {
    return yield* Effect.forEach(
      rows.filter((row) => !row.bare),
      (row, index) =>
        Effect.map(
          resolvedPath(row.path),
          // Git lists the main checkout first; a bare repository has none.
          (root): Located => ({ ...row, root, main: index === 0 && rows[0]?.bare !== true }),
        ),
    ).pipe(Effect.provideContext(context));
  });

  const readFacts = Effect.fn("BranchHygiene.readFacts")(function* (
    projectId: ProjectId,
    { name, repository }: { readonly name: string | undefined; readonly repository: Repository },
    options: { readonly fresh: boolean },
  ) {
    const unavailable = Effect.mapError(() => hygieneError("unavailable"));
    const { root } = repository;
    const read = openPullRequests.read(projectId, { fresh: options.fresh });
    const [current, pullRequests, claimed, threads, worktrees, unpushed] = yield* Effect.all(
      [
        settings.getSettings.pipe(unavailable),
        options.fresh
          ? read
          : read.pipe(
              Effect.timeoutOption(LIST_PULL_REQUESTS_TIMEOUT),
              Effect.map(
                Option.getOrElse((): OpenPullRequestsRead => ({
                  knowledge: "unreadable",
                  open: [],
                })),
              ),
            ),
        branchClaims.read(projectId).pipe(unavailable),
        readCheckoutThreads().pipe(Effect.provideContext(context), unavailable),
        readWorktrees(git, root).pipe(Effect.flatMap(locate)),
        readUnpushedTips(git, repository),
      ],
      { concurrency: "unbounded" },
    );
    return {
      name,
      repository,
      patterns: resolveProjectSettings(current, projectId).settings.branchProtection.patterns,
      pullRequests,
      claims: claimed.claims,
      proposeAfterDays: claimed.proposeAfterDays,
      threads,
      worktrees,
      unpushed,
    } satisfies Facts;
  });

  const list: BranchHygiene["Service"]["list"] = Effect.fn("BranchHygiene.list")(function* (input) {
    const opened = yield* openAll(input.projectId, input.repository);
    const read = (yield* Effect.forEach(
      opened,
      (one) =>
        Effect.gen(function* () {
          const { repository } = one;
          const remote = input.scope === "local" ? null : (input.remote ?? repository.own);
          if (
            input.scope === "remote" &&
            (remote === null || !repository.remotes.includes(remote))
          ) {
            return [];
          }
          const [facts, rows, names] = yield* Effect.all(
            [
              readFacts(input.projectId, one, { fresh: false }),
              cachedRefs(repository, prefixOf(input.scope, remote)),
              readGit(git, repository.root, [
                "for-each-ref",
                "--format=%(refname)%(if)%(symref)%(then) alias%(end)",
                "refs/heads/",
                "refs/remotes/",
              ]),
            ],
            { concurrency: "unbounded" },
          );
          const refs = names.split("\n").filter((name) => name !== "" && !name.endsWith(" alias"));
          return [
            {
              repository,
              facts,
              remote,
              refs,
              all: candidatesOf(one.name, input.scope, remote, rows),
            },
          ];
        }),
      { concurrency: 4 },
    )).flat();
    const first = read[0];
    if (first === undefined) return yield* hygieneError("unknown_remote");
    const query = input.query?.trim().toLowerCase() ?? "";
    const all = read.flatMap((one) => one.all.map((candidate) => ({ one, candidate })));
    const matching = all.filter(
      ({ candidate: { name, row } }) =>
        (input.status === "all" || row.merged === (input.status === "merged")) &&
        (name.toLowerCase().includes(query) || row.subject.toLowerCase().includes(query)),
    );
    const end = input.offset + input.limit;
    const page = matching.slice(input.offset, end);
    const counted = new Map<Candidate, RefRow>();
    for (const one of read) {
      const own = page.filter((entry) => entry.one === one).map(({ candidate }) => candidate);
      const rows = yield* withDivergence(
        git,
        one.repository,
        own.map(({ row }) => row),
      );
      own.forEach((candidate, index) => counted.set(candidate, rows[index] ?? candidate.row));
    }
    const remotes = new Map<string, { branchCount: number; deletable: boolean }>();
    for (const { repository, refs } of read) {
      for (const name of repository.remotes) {
        const known = remotes.get(name);
        const branchCount = refs.filter((ref) => ref.startsWith(`refs/remotes/${name}/`)).length;
        const deletable = name === repository.own && repository.ownDeletable;
        remotes.set(name, {
          branchCount: (known?.branchCount ?? 0) + branchCount,
          deletable: (known?.deletable ?? true) && deletable,
        });
      }
    }
    return {
      base: first.repository.base.label,
      remotes: [...remotes].map(([name, remote]) => ({ name, ...remote })),
      localCount: read.reduce(
        (sum, { refs }) => sum + refs.filter((ref) => ref.startsWith("refs/heads/")).length,
        0,
      ),
      total: matching.length,
      mergedCount: all.filter(({ candidate }) => candidate.row.merged).length,
      entries: page.map(({ one: { facts, remote }, candidate }): BranchEntry => {
        const row = counted.get(candidate) ?? candidate.row;
        return {
          ...named(candidate.repository),
          scope: candidate.scope,
          remote,
          name: candidate.name,
          sha: row.sha,
          ahead: row.ahead,
          behind: row.behind,
          merged: row.merged,
          unpushed: candidate.scope === "local" && facts.unpushed.has(row.sha),
          committedAt:
            row.committedAt === null
              ? null
              : DateTime.formatIso(DateTime.makeUnsafe(row.committedAt * 1000)),
          subject: row.subject,
          uses: branchUses(facts, candidate.name),
          keep: branchReasons(facts, candidate, row.merged),
        };
      }),
      nextOffset: end < matching.length ? end : null,
      pullRequests: first.facts.pullRequests.knowledge,
    };
  });

  /** Whether a commit's work is in the base. */
  const isMerged = Effect.fnUntraced(function* (repository: Repository, sha: string) {
    const missing = yield* readGit(git, repository.root, [
      "rev-list",
      "--max-count=1",
      sha,
      `^${repository.base.sha}`,
    ]);
    return missing.trim() === "";
  });

  /** Whether a detached HEAD holds commits no branch, remote or tag does. */
  const onNoRef = Effect.fnUntraced(function* (repository: Repository, sha: string) {
    const only = yield* readGit(git, repository.root, [
      "rev-list",
      "--max-count=1",
      sha,
      "--not",
      "--branches",
      "--remotes",
      "--tags",
    ]);
    return only.trim() !== "";
  });

  const inspectWorktree = Effect.fnUntraced(function* (
    facts: Facts,
    worktree: Located,
    known?: WorktreeState,
  ) {
    const state = known ?? (yield* readWorktreeState(git, worktree));
    const sha = worktree.sha ?? "";
    const threads = facts.threads.filter((thread) => runsIn(path, thread, worktree.root));
    const claims = facts.claims.filter(
      (claim) =>
        (claim.worktreePath !== null && path.resolve(claim.worktreePath) === worktree.path) ||
        (worktree.branch !== null && claim.branch === worktree.branch),
    );
    const [merged, orphaned] = yield* Effect.all([
      sha === "" ? Effect.succeed(false) : isMerged(facts.repository, sha),
      worktree.branch !== null || sha === ""
        ? Effect.succeed(false)
        : onNoRef(facts.repository, sha),
    ]);
    const keep: BranchKeepReason[] = [];
    if (worktree.main) keep.push("main_checkout");
    if (state === "dirty") keep.push("dirty");
    if (state === "unreadable") keep.push("unreadable");
    if (worktree.locked) keep.push("locked");
    if (threads.some(({ working }) => working)) keep.push("in_use");
    if (claims.some(({ status }) => status === "active")) keep.push("active_delivery");
    if (orphaned) keep.push("unpushed");
    if (threads.some((thread) => thread.open)) keep.push("open_thread");
    return {
      ...named(facts.name),
      path: worktree.path,
      branch: worktree.branch,
      sha,
      main: worktree.main,
      state,
      merged,
      uses: [...claims.map(claimUse), ...threads.map(threadUse)]
        .toSorted((left, right) => Number(right.active) - Number(left.active))
        .slice(0, USES_MAX),
      keep,
    } satisfies WorktreeEntry;
  });

  const inspectWorktrees = (facts: Facts) =>
    Effect.forEach(facts.worktrees, (worktree) => inspectWorktree(facts, worktree), {
      concurrency: 4,
    });

  const worktrees: BranchHygiene["Service"]["worktrees"] = Effect.fn("BranchHygiene.worktrees")(
    function* ({ projectId }) {
      const opened = yield* openAll(projectId);
      const each = yield* Effect.forEach(opened, (one) =>
        readFacts(projectId, one, { fresh: false }).pipe(Effect.flatMap(inspectWorktrees)),
      );
      return { base: opened[0]!.repository.base.label, worktrees: each.flat() };
    },
  );

  const preview: BranchHygiene["Service"]["preview"] = Effect.fn("BranchHygiene.preview")(
    function* ({ projectId }) {
      const opened = yield* openAll(projectId);
      const each = yield* Effect.forEach(opened, (one) => previewOne(projectId, one));
      const kept = new Map<BranchKeepReason, number>();
      for (const [reason, count] of each.flatMap((one) => [...one.kept])) {
        kept.set(reason, (kept.get(reason) ?? 0) + count);
      }
      return {
        base: opened[0]!.repository.base.label,
        pullRequests: each[0]!.pullRequests,
        remove: each.flatMap((one) => one.remove),
        propose: each.flatMap((one) => one.propose),
        kept: [...kept].map(([reason, count]) => ({ reason, count })),
      };
    },
  );

  const previewOne = Effect.fnUntraced(function* (
    projectId: ProjectId,
    one: { readonly name: string | undefined; readonly repository: Repository },
  ) {
    const { repository } = one;
    const [facts, local, remote] = yield* Effect.all(
      [
        readFacts(projectId, one, { fresh: true }),
        cachedRefs(repository, "refs/heads/"),
        repository.own === null
          ? Effect.succeed([])
          : cachedRefs(repository, prefixOf("remote", repository.own)),
      ],
      { concurrency: "unbounded" },
    );
    const branches = [
      ...candidatesOf(one.name, "local", null, local),
      ...candidatesOf(one.name, "remote", repository.own, remote),
    ];
    const kept = new Map<BranchKeepReason, number>();
    const keep = (reason: BranchKeepReason) => kept.set(reason, (kept.get(reason) ?? 0) + 1);
    const remove: CleanupTarget[] = [];
    const freed = new Set<string>();
    const rootOf = new Map(facts.worktrees.map((worktree) => [worktree.path, worktree.root]));
    for (const worktree of yield* inspectWorktrees(facts)) {
      const { branch } = worktree;
      // A detached checkout is some tool's scratch, or a commit someone is looking at.
      if (!worktree.merged || worktree.main || branch === null) continue;
      if (branch === repository.base.name || protects(facts, branch, true)) continue;
      const reason = worktree.keep[0];
      if (reason !== undefined) {
        keep(reason);
        continue;
      }
      freed.add(rootOf.get(worktree.path) ?? worktree.path);
      remove.push({
        kind: "worktree",
        ...named(one.name),
        path: worktree.path,
        branch,
        sha: worktree.sha,
      });
    }

    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const finished = new Set(
      facts.claims.filter(({ status }) => status === "done").map(({ workKey }) => workKey),
    );
    const isLeftover = ({ status, workKey, endedAt }: BranchClaim) =>
      endedAt !== null &&
      status !== "active" &&
      ((status === "cancelled" && finished.has(workKey)) ||
        (facts.proposeAfterDays !== null &&
          now - Date.parse(endedAt) >= facts.proposeAfterDays * DAY_MS));
    const leftovers = new Map(
      facts.claims.filter(isLeftover).map((claim) => [claim.branch, claim]),
    );
    const propose: CleanupProposal[] = [];
    for (const candidate of branches) {
      const { name, row } = candidate;
      const reasons = branchReasons(facts, candidate, row.merged, freed);
      if (row.merged) {
        const reason = reasons[0];
        if (reason === undefined) remove.push(targetOf(candidate));
        else if (reason !== "default_branch" && reason !== "protected") keep(reason);
        continue;
      }
      const claim = leftovers.get(name);
      if (claim?.endedAt == null || holding(reasons, new Set(reasons)).length > 0) continue;
      propose.push({
        target: targetOf(candidate),
        keep: reasons,
        ahead: row.ahead,
        subject: row.subject,
        delivery: claim.label,
        endedAt: claim.endedAt,
      });
    }
    return { pullRequests: facts.pullRequests.knowledge, remove, propose, kept };
  });

  const tips: BranchHygiene["Service"]["tips"] = Effect.fn("BranchHygiene.tips")(function* ({
    projectId,
    repository,
    names,
  }) {
    const { root, own } = yield* open(projectId, repository);
    const at = named(repository);
    const wanted = new Map<string, Omit<BranchTarget, "kind" | "sha">>(
      names.flatMap((name) => [
        [`refs/heads/${name}`, { ...at, scope: "local", remote: null, name }] as const,
        ...(own === null
          ? []
          : [
              [
                `refs/remotes/${own}/${name}`,
                { ...at, scope: "remote", remote: own, name },
              ] as const,
            ]),
      ]),
    );
    const listed = yield* readGit(git, root, [
      "for-each-ref",
      "--format=%(refname) %(objectname)",
      "refs/heads/",
      ...(own === null ? [] : [`refs/remotes/${own}/`]),
    ]);
    return listed.split("\n").flatMap((line): ReadonlyArray<BranchTarget> => {
      const [ref = "", sha = ""] = line.split(" ");
      const branch = wanted.get(ref);
      return branch === undefined ? [] : [{ kind: "branch", ...branch, sha }];
    });
  });

  const fetch: BranchHygiene["Service"]["fetch"] = Effect.fn("BranchHygiene.fetch")(
    function* (input) {
      const fetching = (yield* openAll(input.projectId, input.repository)).flatMap(
        ({ repository }) => {
          const remote = input.remote ?? repository.own;
          return remote === null || !repository.remotes.includes(remote)
            ? []
            : [{ repository, remote }];
        },
      );
      if (fetching.length === 0) return yield* hygieneError("unknown_remote");
      yield* Effect.forEach(
        fetching,
        ({ repository, remote }) =>
          git
            .execute({
              operation: "BranchHygiene.fetch",
              cwd: repository.root,
              args: ["fetch", "--prune", "--quiet", "--no-write-fetch-head", "--", remote],
              env: UNATTENDED,
              timeoutMs: PUSH_TIMEOUT_MS,
            })
            .pipe(
              Effect.tapError((error) => Effect.logWarning("could not fetch a remote", { error })),
              Effect.mapError(() => hygieneError("git_failed")),
              Effect.andThen(git.invalidateRefs(repository.root)),
            ),
        { concurrency: 4, discard: true },
      );
    },
  );

  const removeWorktree = Effect.fnUntraced(function* (
    facts: Facts,
    target: Extract<CleanupTarget, { readonly kind: "worktree" }>,
    confirmed: ReadonlySet<BranchKeepReason>,
  ) {
    const kept = (reason: BranchKeepReason) => ({ target, outcome: "kept", reason }) as const;
    const worktree = facts.worktrees.find((candidate) => candidate.path === target.path);
    if (worktree === undefined) return kept("missing");
    if (worktree.sha !== target.sha || worktree.branch !== target.branch) return kept("moved");
    const entry = yield* inspectWorktree(facts, worktree);
    const reason = holding(entry.keep, confirmed)[0];
    if (reason !== undefined) return kept(reason);
    if (entry.state === "half_removed") {
      const state = yield* restoreHalfRemoved(git, worktree);
      if (state !== "clean") return kept("dirty");
    }
    // Not forced: Git refuses a worktree that changed since it was read.
    return yield* workflow.removeWorktree({ cwd: facts.repository.root, path: worktree.path }).pipe(
      Effect.as({ target, outcome: "removed", reason: null } as const),
      Effect.catch((error) =>
        Effect.logWarning("could not remove a worktree", { error }).pipe(
          Effect.as({ target, outcome: "failed", reason: null } as const),
        ),
      ),
    );
  });

  const shaOf = (stdout: string) =>
    new Map(
      stdout
        .split("\n")
        .map((line) => line.split(/\s+/))
        .flatMap(([sha, ref]) => (sha && ref ? [[ref, sha] as const] : [])),
    );

  /** Deletes the branches in one command, then reads which are gone. */
  const deleteLocal = Effect.fnUntraced(function* (
    repository: Repository,
    branches: ReadonlyArray<Candidate>,
  ) {
    if (branches.length === 0) return new Map<string, string>();
    yield* git
      .execute({
        operation: "BranchHygiene.deleteLocal",
        cwd: repository.root,
        args: ["branch", "-D", "--quiet", "--", ...branches.map(({ name }) => name)],
        allowNonZeroExit: true,
        writesSharedConfig: true,
      })
      .pipe(
        Effect.tap((result) =>
          result.exitCode === 0
            ? Effect.void
            : Effect.logWarning("git kept some local branches", { stderr: result.stderr }),
        ),
        Effect.mapError(() => hygieneError("git_failed")),
      );
    return shaOf(
      yield* readGit(git, repository.root, [
        "for-each-ref",
        "--format=%(objectname) %(refname)",
        "refs/heads/",
      ]),
    );
  });

  /**
   * Deletes the branches on the project's own remote in one push. Each goes only while the remote
   * still has it at the tip that was judged. Answers the ones still there.
   */
  const deleteRemote = Effect.fnUntraced(function* (
    repository: Repository,
    remote: string,
    branches: ReadonlyArray<Candidate>,
  ) {
    if (branches.length === 0) return new Map<string, string>();
    const heads = readGit(git, repository.root, ["ls-remote", "--heads", "--", remote]).pipe(
      Effect.map(shaOf),
    );
    const before = yield* heads;
    const present = branches.filter(
      ({ name, row }) => before.get(`refs/heads/${name}`) === row.sha,
    );
    if (present.length > 0) {
      yield* git
        .execute({
          operation: "BranchHygiene.deleteRemote",
          cwd: repository.root,
          args: [
            "push",
            "--porcelain",
            "--no-verify",
            ...present.map(({ name, row }) => `--force-with-lease=refs/heads/${name}:${row.sha}`),
            remote,
            ...present.map(({ name }) => `:refs/heads/${name}`),
          ],
          env: UNATTENDED,
          allowNonZeroExit: true,
          timeoutMs: PUSH_TIMEOUT_MS,
        })
        .pipe(
          Effect.tap((result) =>
            result.exitCode === 0
              ? Effect.void
              : Effect.logWarning("the remote kept some branches", { stderr: result.stderr }),
          ),
          Effect.mapError(() => hygieneError("git_failed")),
        );
    }
    const after = present.length > 0 ? yield* heads : before;
    // The host, or someone else, deleted these: only the local copy of the ref is left.
    const stale = branches.filter(({ name }) => !before.has(`refs/heads/${name}`));
    if (stale.length > 0) {
      yield* git
        .execute({
          operation: "BranchHygiene.dropStaleRefs",
          cwd: repository.root,
          args: ["update-ref", "--stdin"],
          stdin: stale.map(({ row }) => `delete ${row.ref} ${row.sha}\n`).join(""),
        })
        .pipe(Effect.ignore);
    }
    return after;
  });

  /** Each target in the repository it names, judged and removed there. */
  const remove: BranchHygiene["Service"]["remove"] = Effect.fn("BranchHygiene.remove")(function* (
    { projectId, targets },
    options,
  ) {
    const outcomes = new Map<CleanupTarget, CleanupOutcome>();
    const names = [...new Set(targets.map(({ target }) => target.repository))];
    for (const name of names) {
      const own = targets.filter(({ target }) => target.repository === name);
      const opened = yield* open(projectId, name).pipe(
        Effect.map((repository) => ({ name, repository })),
        // A repository that is gone or no longer tracked keeps what it held.
        Effect.orElseSucceed(() => undefined),
      );
      if (opened === undefined) continue;
      const { outcomes: done } = yield* removeIn(projectId, opened, own, options);
      for (const outcome of done) outcomes.set(outcome.target, outcome);
    }
    return {
      outcomes: targets.map(
        ({ target }) =>
          outcomes.get(target) ?? { target, outcome: "failed" as const, reason: null },
      ),
    };
  });

  const removeIn = Effect.fnUntraced(function* (
    projectId: ProjectId,
    one: { readonly name: string | undefined; readonly repository: Repository },
    targets: CleanupRemoveInput["targets"],
    options: RemoveOptions | undefined,
  ) {
    const { repository } = one;
    return yield* locks.withLock(
      repository.root,
      Effect.gen(function* () {
        const outcomes = new Map<CleanupTarget, CleanupOutcome>();
        const facts = yield* readFacts(projectId, one, { fresh: true });
        for (const { target, confirmed } of targets) {
          if (target.kind !== "worktree") continue;
          outcomes.set(target, yield* removeWorktree(facts, target, new Set(confirmed)));
        }

        // Read after the worktrees went, which is what frees their branches.
        const checkedOut = yield* readWorktrees(git, repository.root).pipe(Effect.flatMap(locate));
        const now: Facts = { ...facts, worktrees: checkedOut };
        const wanted = targets.flatMap(({ target, confirmed }) =>
          target.kind === "branch" ? [{ target, confirmed }] : [],
        );
        const refsFor = (scope: BranchScope, remote: string | null) =>
          wanted.some(({ target }) => target.scope === scope && target.remote === remote)
            ? readRefs(git, repository, prefixOf(scope, remote)).pipe(
                Effect.map((rows) =>
                  candidatesOf(one.name, scope, remote, rows).map(
                    (candidate) => [candidate.name, candidate] as const,
                  ),
                ),
              )
            : Effect.succeed([]);
        const local = new Map(yield* refsFor("local", null));
        const remote = new Map(
          repository.own === null ? [] : yield* refsFor("remote", repository.own),
        );
        const going: Array<{ readonly target: CleanupTarget; readonly candidate: Candidate }> = [];
        for (const { target, confirmed } of wanted) {
          const kept = (reason: BranchKeepReason) =>
            outcomes.set(target, { target, outcome: "kept", reason });
          if (target.scope === "remote" && target.remote !== repository.own) {
            kept("other_remote");
            continue;
          }
          const candidate = (target.scope === "local" ? local : remote).get(target.name);
          if (candidate === undefined) {
            kept("missing");
            continue;
          }
          if (candidate.row.sha !== target.sha) {
            kept("moved");
            continue;
          }
          const merged =
            candidate.row.merged || options?.mergedHeads?.has(candidate.row.sha) === true;
          const reason = holding(branchReasons(now, candidate, merged), new Set(confirmed))[0];
          if (reason === undefined) going.push({ target, candidate });
          else kept(reason);
        }

        const settle = (scope: BranchScope, left: ReadonlyMap<string, string> | null) => {
          for (const { target, candidate } of going) {
            if (candidate.scope !== scope) continue;
            const tip = left?.get(`refs/heads/${candidate.name}`);
            outcomes.set(
              target,
              left === null || tip === candidate.row.sha
                ? { target, outcome: "failed", reason: null }
                : tip === undefined
                  ? { target, outcome: "removed", reason: null }
                  : { target, outcome: "kept", reason: "moved" },
            );
          }
        };
        const of = (scope: BranchScope) =>
          going.filter(({ candidate }) => candidate.scope === scope).map((one) => one.candidate);
        // One side failing must not hide what the other removed.
        const orNull = Effect.catch(() => Effect.succeed(null));
        settle(
          "remote",
          yield* deleteRemote(repository, repository.own ?? "", of("remote")).pipe(orNull),
        );
        settle("local", yield* deleteLocal(repository, of("local")).pipe(orNull));
        yield* git.invalidateRefs(repository.root);
        return {
          outcomes: targets.map(
            ({ target }) =>
              outcomes.get(target) ?? { target, outcome: "failed" as const, reason: null },
          ),
        };
      }),
    );
  });

  const restore: BranchHygiene["Service"]["restore"] = Effect.fn("BranchHygiene.restore")(
    function* ({ projectId, repository: repositoryName, scope, remote, name, sha }) {
      const repository = yield* open(projectId, repositoryName);
      const { root, own } = repository;
      const run = (
        args: ReadonlyArray<string>,
        code: BranchHygieneError["code"],
        writesSharedConfig = false,
      ) =>
        git
          .execute({
            operation: "BranchHygiene.restore",
            cwd: root,
            args,
            env: UNATTENDED,
            timeoutMs: PUSH_TIMEOUT_MS,
            writesSharedConfig,
          })
          .pipe(
            Effect.tapError((error) => Effect.logWarning("could not restore a branch", { error })),
            Effect.mapError(() => hygieneError(code)),
          );
      yield* run(["check-ref-format", `refs/heads/${name}`], "git_failed");
      yield* run(["cat-file", "-e", `${sha}^{commit}`], "commit_missing");
      if (scope === "remote") {
        if (remote !== own || own === null || !repository.ownDeletable) {
          return yield* hygieneError("remote_refused");
        }
        // The empty lease lets the push create the branch and never move one.
        yield* run(
          [
            "push",
            "--no-verify",
            `--force-with-lease=refs/heads/${name}:`,
            own,
            `${sha}:refs/heads/${name}`,
          ],
          "branch_exists",
        );
      } else {
        yield* run(["branch", "--no-track", "--", name, sha], "branch_exists");
        if (own !== null) {
          // Deleting it dropped which remote branch it follows; one that is gone stays dropped.
          yield* run(
            ["branch", `--set-upstream-to=${own}/${name}`, "--", name],
            "git_failed",
            true,
          ).pipe(Effect.ignore);
        }
      }
      yield* git.invalidateRefs(root);
    },
  );

  return BranchHygiene.of({
    repositories,
    list,
    worktrees,
    preview,
    tips,
    fetch,
    remove,
    restore,
  });
});

export const layer = Layer.effect(BranchHygiene, make);
