import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  workItemLinkTarget,
  workItemOwningProject,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type WorkItemRef,
  type WorkThreadLink,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ListChecksIcon, PlusIcon } from "lucide-react";
import { type ComponentType, type ReactNode, useState } from "react";

import { ThreadDetailsControl } from "../../components/chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../../components/chat/ThreadDetailsSection";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { openLinkWorkItemDialog } from "./LinkWorkItemDialog";
import { STATUS_LABELS, workCommandError } from "./shared";
import { useWorkReadable, useWorkWritable, workCommands, workEnvironment } from "./state";

/**
 * What another feature says of a linked item in place of its Work status, which it receives as
 * `fallback` and renders when it has nothing to say. The caller passes it in.
 */
export type WorkItemSignal = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly item: { readonly ref: WorkItemRef };
  readonly fallback?: ReactNode;
}>;

/** The Work items linked to a thread, with the way to open, unlink and link another. */
export function LinkedWorkSection({
  environmentId,
  threadId,
  itemSignal,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  itemSignal?: WorkItemSignal | undefined;
}) {
  const readable = useWorkReadable(environmentId);
  const shell = useThreadShell(scopeThreadRef(environmentId, threadId));
  if (!readable || shell === null) return null;
  return (
    <LinkedWorkRows environmentId={environmentId} threadId={threadId} itemSignal={itemSignal} />
  );
}

function LinkedWorkRows({
  environmentId,
  threadId,
  itemSignal: ItemSignal,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  itemSignal: WorkItemSignal | undefined;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(workEnvironment.links({ environmentId, input: { threadId } }));
  const canWrite = useWorkWritable(environmentId, workCommands.setLink, "links");
  const links = query.data?.links ?? [];
  // Disconnected sources too: a link outlives its source's connection, and still names its project.
  const sourcesQuery = useEnvironmentQuery(
    links.length === 0
      ? null
      : workEnvironment.sources({ environmentId, input: { includeDisconnected: true } }),
  );
  const sources = sourcesQuery.data?.sources ?? [];
  const sourcesRead = sourcesQuery.data !== null || sourcesQuery.error !== null;
  return (
    <ThreadDetailsSection
      headingId={`thread-work-${threadId}`}
      title={gt({ context: "thread details section listing linked work items" })`Work`}
      actions={
        canWrite ? (
          <ThreadDetailsControl
            panel={false}
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Link work item`}
            onClick={() => openLinkWorkItemDialog(scopeThreadRef(environmentId, threadId))}
          >
            <PlusIcon />
          </ThreadDetailsControl>
        ) : null
      }
    >
      {query.data === null ? null : links.length === 0 ? (
        <p className="px-2 text-muted-foreground text-xs">
          <T>No linked work items.</T>
        </p>
      ) : (
        <ul className="m-0 list-none p-0">
          {links.map((link) => (
            <LinkedWorkRow
              key={workItemRefString(link.ref)}
              environmentId={environmentId}
              threadId={threadId}
              link={link}
              projectId={workItemOwningProject(sources, link.ref)}
              sourcesRead={sourcesRead}
              canWrite={canWrite}
              itemSignal={ItemSignal}
            />
          ))}
        </ul>
      )}
    </ThreadDetailsSection>
  );
}

function LinkedWorkRow({
  environmentId,
  threadId,
  link,
  projectId,
  sourcesRead,
  canWrite,
  itemSignal: ItemSignal,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  link: WorkThreadLink;
  projectId: ProjectId | undefined;
  sourcesRead: boolean;
  canWrite: boolean;
  itemSignal: WorkItemSignal | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const setLink = useAtomCommand(workCommands.setLink);
  const [unlinkError, setUnlinkError] = useState<string | null>(null);
  // The link's snapshot is the item as it was when linked; show it only until the item is read.
  const current =
    useEnvironmentQuery(workEnvironment.detail({ environmentId, input: { ref: link.ref } })).data ??
    link.snapshot;
  const statusText =
    projectId === undefined && sourcesRead
      ? gt`Project unavailable`
      : messages(STATUS_LABELS[current.status]);
  const unlink = async () => {
    setUnlinkError(null);
    const result = await setLink({
      environmentId,
      input: { ref: link.ref, threadId, action: "unlink" },
    });
    if (result._tag !== "Success") setUnlinkError(workCommandError(result));
  };
  return (
    <li className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <ThreadDetailsControl
          multiline
          disabled={projectId === undefined}
          onClick={() => {
            if (projectId === undefined) return;
            void navigate(workItemLinkTarget({ environmentId, projectId, ref: link.ref }));
          }}
          className="min-w-0 flex-1"
        >
          <ListChecksIcon aria-hidden className="size-3.5 shrink-0 self-start" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-1">
              <span className="shrink-0 text-muted-foreground text-xs">{link.snapshot.key}</span>
              {/* Narrow, the badge clips to its tinted edge; the key always reads whole. */}
              <span className="ml-auto flex min-w-0 overflow-hidden text-muted-foreground text-xs">
                {ItemSignal ? (
                  <ItemSignal environmentId={environmentId} item={link} fallback={statusText} />
                ) : (
                  statusText
                )}
              </span>
            </span>
            <span className="min-w-0 truncate text-left">{current.title}</span>
          </span>
        </ThreadDetailsControl>
        {canWrite ? (
          <ThreadDetailsControl
            panel={false}
            size="xs"
            variant="ghost"
            tone="muted"
            onClick={() => void unlink()}
          >
            <T>Unlink</T>
          </ThreadDetailsControl>
        ) : null}
      </div>
      {unlinkError === null ? null : (
        <p role="alert" className="px-2 text-destructive text-xs">
          {gt`Couldn't unlink ${{ key: link.snapshot.key }}`}: {unlinkError}
        </p>
      )}
    </li>
  );
}
