import { workLinkCandidates } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { useQuietThreadShells } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { workCommandError } from "./shared";
import { workCommands } from "./state";
import { WorkSearchList } from "./WorkSearchPicker";

/** Picks a thread of the item's project to link; the Work page has no current thread. */
export function LinkThreadDialog({
  open,
  environmentId,
  projectId,
  itemRef,
  linkedThreadIds,
  onOpenChange,
}: {
  open: boolean;
  environmentId: EnvironmentId;
  projectId: ProjectId;
  itemRef: WorkItemRef;
  linkedThreadIds: ReadonlyArray<ThreadId>;
  onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const shells = useQuietThreadShells();
  const setLink = useAtomCommand(workCommands.setLink);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const candidates = workLinkCandidates(shells, {
    environmentId,
    projectId,
    linked: linkedThreadIds,
    query,
  });

  const link = async (threadId: ThreadId) => {
    setPending(true);
    const result = await setLink({
      environmentId,
      input: { ref: itemRef, threadId, action: "link" },
    });
    setPending(false);
    if (result._tag === "Success") onOpenChange(false);
    else setError(workCommandError(result));
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Link to a thread</T>
          </DialogTitle>
          <DialogDescription>
            <T>Choose a thread in this project.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-2">
            <WorkSearchList
              rows={candidates.map((shell) => ({
                key: shell.id,
                label: shell.title,
                disabled: pending,
                threadId: shell.id,
              }))}
              query={query}
              onQueryChange={setQuery}
              onPick={(row) => void link(row.threadId)}
              inputLabel={gt`Search threads`}
              placeholder={gt`Search threads`}
              empty={gt`No matching threads.`}
            />
            {error ? <p className="text-destructive text-xs">{error}</p> : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={pending}
          >
            <T>Cancel</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
