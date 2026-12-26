import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  BranchEntry,
  CleanupPreview,
  CleanupTarget,
  WorktreeEntry,
} from "@t3tools/contracts/fd/branch-hygiene";
import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { loadCaller, resolveProjectId } from "../../../mcp/threadAccess.ts";
import * as BranchHygiene from "../BranchHygiene.ts";
import { BranchHygieneToolkit } from "./tools.ts";

/** Rows an answer holds, so a repository with thousands of branches does not fill a context. */
const PAGE = 50;
const PREVIEW_NAMES = 100;

const targetProject = Effect.fnUntraced(function* (projectId: ProjectId | undefined) {
  return yield* resolveProjectId(yield* loadCaller(), projectId);
});

const usesOf = (uses: BranchEntry["uses"]) =>
  uses.length === 0 ? {} : { uses: uses.map(({ kind, label }) => `${kind}: ${label}`) };
const keepOf = (keep: BranchEntry["keep"]) => (keep.length === 0 ? {} : { keep });

/** The repository a row is in, for a project that tracks several; none for the project's own. */
const repositoryOf = (row: { readonly repository?: string }) =>
  row.repository === undefined ? {} : { repository: row.repository };

const branchRow = (entry: BranchEntry) => ({
  ...repositoryOf(entry),
  name: entry.name,
  sha: entry.sha.slice(0, 12),
  merged: entry.merged,
  ahead: entry.ahead,
  behind: entry.behind,
  committedAt: entry.committedAt,
  subject: entry.subject,
  ...(entry.unpushed ? { unpushed: true } : {}),
  ...usesOf(entry.uses),
  ...keepOf(entry.keep),
});

const worktreeRow = (entry: WorktreeEntry) => ({
  ...repositoryOf(entry),
  path: entry.path,
  branch: entry.branch,
  state: entry.state,
  merged: entry.merged,
  ...usesOf(entry.uses),
  ...keepOf(entry.keep),
});

const group = (targets: ReadonlyArray<CleanupTarget>) => ({
  total: targets.length,
  names: targets
    .slice(0, PREVIEW_NAMES)
    .map((target) =>
      target.kind === "worktree"
        ? target.path
        : target.repository === undefined
          ? target.name
          : `${target.repository}: ${target.name}`,
    ),
});

const previewAnswer = (preview: CleanupPreview) => ({
  base: preview.base,
  pullRequests: preview.pullRequests,
  remove: {
    worktrees: group(preview.remove.filter(({ kind }) => kind === "worktree")),
    localBranches: group(
      preview.remove.filter((target) => target.kind === "branch" && target.scope === "local"),
    ),
    remoteBranches: group(
      preview.remove.filter((target) => target.kind === "branch" && target.scope === "remote"),
    ),
  },
  propose: {
    total: preview.propose.length,
    branches: preview.propose
      .slice(0, PREVIEW_NAMES)
      .map(({ target, keep, ahead, subject, delivery, endedAt }) => ({
        ...repositoryOf(target),
        ...(target.kind === "branch"
          ? { name: target.name, remote: target.remote }
          : { path: target.path }),
        keep,
        ahead,
        subject,
        delivery,
        endedAt,
      })),
  },
  kept: preview.kept,
});

export const toolLayer = McpToolAccess.toLayer(BranchHygieneToolkit, {
  branch_list: McpToolAccess.reads(({ scope, projectId, offset, ...filters }) =>
    Effect.gen(function* () {
      const service = yield* BranchHygiene.BranchHygiene;
      const project = yield* targetProject(projectId);
      if (scope === "worktrees") {
        const { base, worktrees } = yield* service.worktrees({ projectId: project });
        return { base, worktrees: worktrees.map(worktreeRow) };
      }
      const { status, query, remote } = filters;
      const listed = yield* service.list({
        projectId: project,
        scope,
        status: status ?? "all",
        offset: offset ?? 0,
        limit: PAGE,
        ...(query === undefined ? {} : { query }),
        ...(remote === undefined ? {} : { remote }),
      });
      return {
        base: listed.base,
        remotes: listed.remotes.map(({ name }) => name),
        total: listed.total,
        mergedCount: listed.mergedCount,
        branches: listed.entries.map(branchRow),
        nextOffset: listed.nextOffset,
      };
    }),
  ),
  branch_cleanup_preview: McpToolAccess.reads(({ projectId }) =>
    Effect.gen(function* () {
      const service = yield* BranchHygiene.BranchHygiene;
      return previewAnswer(yield* service.preview({ projectId: yield* targetProject(projectId) }));
    }),
  ),
});
