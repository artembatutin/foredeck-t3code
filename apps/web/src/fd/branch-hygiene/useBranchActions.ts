import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  cleanupBatches,
  type CleanupChoice,
  type DeletedBranch,
  deletedBranches,
} from "@t3tools/client-runtime/fd/branch-hygiene";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { CleanupOutcome } from "@t3tools/contracts/fd/branch-hygiene";
import { msg } from "gt-react";
import { useContext, useState } from "react";

import { m } from "../../i18n/messages";
import { useAtomCommand } from "../../state/use-atom-command";
import { cleanupOutcomeText, targetName } from "./outcome";
import { branchHygieneEnvironment, deletedBranchesAtom } from "./state";

export interface BranchProject {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

const failureText = (result: Parameters<typeof squashAtomCommandFailure>[0]) => {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : m(msg("The branch request failed."));
};

const sameBranch = (left: DeletedBranch, right: DeletedBranch) =>
  left.repository === right.repository &&
  left.scope === right.scope &&
  left.remote === right.remote &&
  left.name === right.name;

/** Deleting, restoring and fetching in one project, with what this client deleted so far. */
export function useBranchActions({ environmentId, projectId }: BranchProject) {
  const registry = useContext(RegistryContext);
  const removeCommand = useAtomCommand(branchHygieneEnvironment.remove);
  const restoreCommand = useAtomCommand(branchHygieneEnvironment.restore);
  const fetchCommand = useAtomCommand(branchHygieneEnvironment.fetch);
  const allowed = useAtomValue(branchHygieneEnvironment.remove.permissionAtom(environmentId));
  const [pending, setPending] = useState<"remove" | "restore" | "fetch" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const deletedAtom = deletedBranchesAtom(`${environmentId}:${projectId}`);
  const deleted = useAtomValue(deletedAtom);

  const changed = () =>
    registry.update(branchHygieneEnvironment.changes(environmentId), (count) => count + 1);

  /** Sends the choices a batch at a time; a failed request ends it, keeping what went before. */
  const remove = async (
    choices: ReadonlyArray<CleanupChoice>,
    onProgress?: (outcomes: ReadonlyArray<CleanupOutcome>) => void,
  ) => {
    setPending("remove");
    setError(null);
    const outcomes: Array<CleanupOutcome> = [];
    let failure: string | null = null;
    for (const targets of cleanupBatches(choices)) {
      const result = await removeCommand({ environmentId, input: { projectId, targets } });
      if (result._tag === "Failure") {
        failure = failureText(result);
        break;
      }
      outcomes.push(...result.value.outcomes);
      const gone = deletedBranches(result.value.outcomes);
      registry.update(deletedAtom, (before) => [
        ...gone,
        ...before.filter((one) => !gone.some((other) => sameBranch(one, other))),
      ]);
      onProgress?.([...outcomes]);
    }
    setPending(null);
    setError(failure);
    changed();
    return { outcomes, failure };
  };

  /** One target's Delete: a target the server kept or could not delete says why in `error`. */
  const removeOne = async (choice: CleanupChoice) => {
    const { outcomes, failure } = await remove([choice]);
    if (failure !== null) return;
    const left = outcomes.find(({ outcome }) => outcome !== "removed");
    if (left !== undefined) setError(`${targetName(left.target)} ${cleanupOutcomeText(left)}`);
  };

  const restore = async (branch: DeletedBranch) => {
    setPending("restore");
    setError(null);
    const result = await restoreCommand({ environmentId, input: { projectId, ...branch } });
    setPending(null);
    if (result._tag === "Failure") return setError(failureText(result));
    registry.update(deletedAtom, (before) => before.filter((one) => !sameBranch(one, branch)));
    changed();
  };

  const fetch = async (remote?: string) => {
    setPending("fetch");
    setError(null);
    const result = await fetchCommand({
      environmentId,
      input: { projectId, ...(remote === undefined ? {} : { remote }) },
    });
    setPending(null);
    if (result._tag === "Failure") return setError(failureText(result));
    changed();
  };

  return { allowed, pending, error, deleted, remove, removeOne, restore, fetch };
}
