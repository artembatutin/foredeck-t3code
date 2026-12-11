import type { WorkTransition } from "@t3tools/contracts/fd/work-management";
import { T, Var } from "gt-react";

import { Button } from "../../components/ui/button";

/** An Undo the owner finishes by picking a transition to `status`, the one it goes back to. */
export interface WorkUndoing {
  readonly restoreRelease: string;
  readonly expectedRevision?: string;
  readonly status?: string;
}

/**
 * The transitions that reach one status, to pick from; one that needs fields cannot be picked.
 * `status` names that status where the owner did not just pick it, as on an Undo.
 */
export function WorkTransitionChoices({
  candidates,
  status,
  onPick,
}: {
  candidates: ReadonlyArray<WorkTransition>;
  status?: string | undefined;
  onPick: (transition: WorkTransition) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="text-muted-foreground text-xs">
        {status === undefined ? (
          <T>Several transitions reach that status:</T>
        ) : (
          <T>
            Several transitions reach <Var>{status}</Var>:
          </T>
        )}
      </p>
      <div className="flex flex-wrap gap-1">
        {candidates.map((candidate) => (
          <Button
            key={candidate.id}
            size="xs"
            variant="outline"
            disabled={candidate.requiresFields}
            onClick={() => onPick(candidate)}
          >
            {candidate.name}
          </Button>
        ))}
      </div>
    </div>
  );
}
