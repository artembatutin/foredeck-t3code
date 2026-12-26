import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { workItemStatus } from "@t3tools/client-runtime/fd/work-management";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { WorkItemSummary, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";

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
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useProject, useThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { FdInlineError } from "../states";
import { useOpenProjectSettings } from "./projectSettingsLink";
import { WorkStatusBadge, workCommandError } from "./shared";
import { WorkNoSourcesText } from "./WorkNoSources";
import { WorkSearchList } from "./WorkSearchPicker";
import {
  useWorkReadable,
  useWorkStatusWorkflow,
  useWorkWritable,
  workCommands,
  workEnvironment,
} from "./state";

/**
 * Which thread has the link-work-item dialog open. Set by any entry point (palette, thread
 * details) and rendered once by the chat view, so it outlives a palette that closes on run.
 */
const linkWorkItemThreadAtom = Atom.make<ScopedThreadRef | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("work:link-dialog-thread"),
);

export function openLinkWorkItemDialog(threadRef: ScopedThreadRef): void {
  appAtomRegistry.set(linkWorkItemThreadAtom, threadRef);
}

/** Mounted once per chat view; shows the dialog for whichever thread asked for it. */
export function LinkWorkItemDialogHost() {
  const threadRef = useAtomValue(linkWorkItemThreadAtom);
  const thread = useThreadShell(threadRef);
  const readable = useWorkReadable(threadRef?.environmentId ?? null);
  if (threadRef === null || thread === null || !readable) return null;
  return (
    <LinkWorkItemDialog
      threadRef={threadRef}
      projectId={thread.projectId}
      onClose={() => appAtomRegistry.set(linkWorkItemThreadAtom, null)}
    />
  );
}

export function LinkWorkItemDialog({
  threadRef,
  projectId,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  projectId: ProjectId;
  onClose: () => void;
}) {
  const gt = useGT();
  const environmentId = threadRef.environmentId;
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const openProjectSettings = useOpenProjectSettings();
  const sources = useEnvironmentQuery(
    workEnvironment.sources({
      environmentId,
      input: { projectId, includeDisconnected: false },
    }),
  );
  const available = sources.data?.sources ?? [];
  const [sourceId, setSourceId] = useState<WorkSourceId | null>(null);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const setLink = useAtomCommand(workCommands.setLink);
  const canLink = useWorkWritable(environmentId, workCommands.setLink, "links");
  const selected = sourceId ?? available[0]?.sourceId ?? null;
  const statusWorkflow = useWorkStatusWorkflow(environmentId, selected);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce timer for the search query
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const list = useEnvironmentQuery(
    selected === null
      ? null
      : workEnvironment.list({
          environmentId,
          input: {
            sourceId: selected,
            limit: 30,
            ...(debounced.length === 0 ? {} : { search: debounced }),
          },
        }),
  );

  const link = async (item: WorkItemSummary) => {
    setPending(true);
    const result = await setLink({
      environmentId,
      input: { ref: item.ref, threadId: threadRef.threadId, action: "link" },
    });
    setPending(false);
    if (result._tag === "Success") onClose();
    else setError(workCommandError(result));
  };

  return (
    <Dialog open onOpenChange={(next) => (next || pending ? undefined : onClose())}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Link work item</T>
          </DialogTitle>
          <DialogDescription>
            <T>Attach a Work item of this project to the thread.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-2">
            {available.length === 0 ? (
              sources.isPending ? (
                <p className="text-muted-foreground text-sm">{gt`Loading sources…`}</p>
              ) : sources.error ? (
                <ReadFailure message={sources.error} onRetry={sources.refresh} />
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-muted-foreground text-sm">
                    <WorkNoSourcesText />
                  </p>
                  {project === null ? null : (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        onClose();
                        openProjectSettings(project, "work-sources");
                      }}
                    >
                      <PlusIcon />
                      <T>Add a source</T>
                    </Button>
                  )}
                </div>
              )
            ) : (
              <WorkSearchList
                beside={
                  available.length > 1 ? (
                    <Select
                      value={selected}
                      onValueChange={(value) => setSourceId(value as WorkSourceId)}
                    >
                      <SelectTrigger aria-label={gt`Work source`} className="w-44" size="sm">
                        <SelectValue>
                          {available.find((source) => source.sourceId === selected)?.label}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {available.map((source) => (
                          <SelectItem key={source.sourceId} value={source.sourceId}>
                            {source.label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  ) : undefined
                }
                rows={(list.data?.items ?? []).map((item) => ({
                  key: item.ref.itemId,
                  label: item.title,
                  disabled: pending || !canLink,
                  lead: (
                    <span className="shrink-0 font-mono text-muted-foreground text-xs">
                      {item.key}
                    </span>
                  ),
                  detail: (
                    <WorkStatusBadge status={workItemStatus(item)} workflow={statusWorkflow} />
                  ),
                  item,
                }))}
                query={search}
                onQueryChange={setSearch}
                onPick={(row) => void link(row.item)}
                inputLabel={gt`Search items`}
                placeholder={gt`Search items`}
                empty={list.data ? gt`No item matches.` : list.error ? "" : gt`Loading items…`}
              />
            )}
            {!canLink ? (
              <p className="text-muted-foreground text-xs">
                <T>This connection cannot link Work items right now.</T>
              </p>
            ) : null}
            {list.error === null ? null : list.data ? (
              <FdInlineError>{list.error}</FdInlineError>
            ) : (
              <ReadFailure message={list.error} onRetry={list.refresh} />
            )}
            {error ? <p className="text-destructive text-xs">{error}</p> : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button size="sm" variant="outline" onClick={onClose} disabled={pending}>
            <T>Cancel</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ReadFailure({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <FdInlineError>{message}</FdInlineError>
      <Button size="xs" variant="outline" onClick={onRetry}>
        <T>Retry</T>
      </Button>
    </div>
  );
}
