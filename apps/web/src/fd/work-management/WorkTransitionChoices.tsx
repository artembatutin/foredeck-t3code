import type { WorkTransition } from "@t3tools/contracts/fd/work-management";
import { T } from "gt-react";

import { Button } from "../../components/ui/button";

/** The transitions that reach one status, to pick from; one that needs fields cannot be picked. */
export function WorkTransitionChoices({
  candidates,
  onPick,
}: {
  candidates: ReadonlyArray<WorkTransition>;
  onPick: (transition: WorkTransition) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="text-muted-foreground text-xs">
        <T>Several transitions reach that status:</T>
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
