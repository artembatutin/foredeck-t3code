import type { FactoryBranchCleanup } from "@t3tools/contracts/fd/factory";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { branchKeepReasonText } from "../branch-hygiene/index.ts";

const WHERE = {
  both: msg({ context: "where a git branch was deleted or stays" })`here and on the remote`,
  local: msg({ context: "where a git branch was deleted or stays" })`here`,
  remote: msg({ context: "where a git branch was deleted or stays" })`on the remote`,
} as const;

/** What became of an ended delivery's branch, in one line; undefined when nothing is known. */
export const factoryBranchCleanupLine = (
  cleanup: FactoryBranchCleanup | undefined,
  resolve: M = mFallback,
): string | undefined => {
  if (cleanup === undefined) return undefined;
  const where = (state: "deleted" | "kept") => {
    const local = cleanup.local === state;
    const remote = cleanup.remote === state;
    return local && remote
      ? resolve(WHERE.both)
      : local
        ? resolve(WHERE.local)
        : remote
          ? resolve(WHERE.remote)
          : undefined;
  };
  const deleted = where("deleted");
  const kept = where("kept");
  const why =
    cleanup.reason === "setting"
      ? resolve(msg("the project's settings keep it"))
      : cleanup.reason === "failed"
        ? resolve(msg("it could not be deleted"))
        : cleanup.reason === undefined
          ? undefined
          : branchKeepReasonText(cleanup.reason, resolve);
  const lines = [
    deleted === undefined
      ? undefined
      : cleanup.sha === undefined
        ? resolve(msg`Deleted ${{ where: deleted }}.`)
        : resolve(
            msg`Deleted ${{ where: deleted }}. It ended at ${{ commit: cleanup.sha.slice(0, 10) }}.`,
          ),
    kept === undefined
      ? undefined
      : why === undefined
        ? resolve(msg`Kept ${{ where: kept }}.`)
        : resolve(msg`Kept ${{ where: kept }}: ${{ reason: why }}.`),
  ].filter((line) => line !== undefined);
  return lines.length === 0 ? undefined : lines.join(" ");
};
