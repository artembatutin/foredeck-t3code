import type { BranchKeepReason } from "@t3tools/contracts/fd/branch-hygiene";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

const KEEP_REASONS = {
  default_branch: msg("the default branch"),
  protected: msg("protected"),
  checked_out: msg("checked out in a worktree"),
  open_pull_request: msg("open pull request"),
  pull_requests_unreadable: msg("open pull requests could not be read"),
  pull_requests_unsupported: msg("open pull requests cannot be checked on this remote"),
  active_delivery: msg("a delivery is using it"),
  other_remote: msg("on another remote"),
  moved: msg("it changed since this was read"),
  missing: msg("it is gone"),
  main_checkout: msg("the project's own folder"),
  dirty: msg("uncommitted changes"),
  locked: msg("locked"),
  in_use: msg("a thread is working in it"),
  unreadable: msg("it could not be read"),
  unmerged: msg("not merged"),
  unpushed: msg("has commits no remote has"),
  open_thread: msg("an open thread uses it"),
} satisfies Record<BranchKeepReason, Parameters<M>[0]>;

/** Why a branch or worktree stays, in a few lowercase words; undefined for one unknown here. */
export const branchKeepReasonText = (reason: string, resolve: M = mFallback): string | undefined =>
  Object.hasOwn(KEEP_REASONS, reason)
    ? resolve(KEEP_REASONS[reason as BranchKeepReason])
    : undefined;
