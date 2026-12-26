import { branchKeepReasonText, branchLabel } from "@t3tools/client-runtime/fd/branch-hygiene";
import type { CleanupOutcome, CleanupTarget } from "@t3tools/contracts/fd/branch-hygiene";
import { msg, mSource, part, plural } from "gt-react";

import { type MessageResolver } from "../../i18n/messages";

export const targetName = (target: CleanupTarget) =>
  target.kind === "worktree" ? target.path : branchLabel(target);

/** Why a cleanup left its target, as the bulk dialog and a single Delete say it; null once removed. */
export const cleanupOutcomeText = (
  { outcome, reason }: Pick<CleanupOutcome, "outcome" | "reason">,
  resolve: MessageResolver = mSource,
): string | null => {
  if (outcome === "removed") return null;
  if (outcome === "failed") return resolve(msg("could not be deleted"));
  const why =
    (reason === null ? undefined : branchKeepReasonText(reason, resolve)) ??
    resolve(msg("it changed since this was read"));
  return resolve(msg`kept: ${{ reason: why }}`);
};

/** The line under the branch filters when nothing filters them. */
export const branchCountText = (
  { total, merged, base }: { total: number; merged: number; base: string },
  resolve: MessageResolver = mSource,
): string =>
  resolve(
    msg`${plural(
      { count: total },
      {
        one: part`${{ total }} branch, ${{ merged }} merged into ${{ base }}.`,
        other: part`${{ total }} branches, ${{ merged }} merged into ${{ base }}.`,
      },
    )}`,
  );

/** Why every control is greyed on a connection that may not change branches; null when it may. */
export const readOnlyText = (allowed: boolean, resolve: MessageResolver = mSource): string | null =>
  allowed
    ? null
    : resolve(msg("This connection can view branches and worktrees but cannot change them."));
