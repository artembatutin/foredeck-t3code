import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  factoryGroupedThreadLabel,
  factoryScheduledRunCount,
  factoryThreadGroupCount,
  factoryThreadGroupShownCount,
  type FactoryGroupedThreadLabel,
  type FactoryThreadGroup,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import { CircleDotIcon, HammerIcon, HistoryIcon, ScanSearchIcon } from "lucide-react";
import { FdDisclosureChevron } from "../list-rows";
import type { ReactNode, SyntheticEvent } from "react";

import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import {
  useFactoryGroupedThreadLabel,
  useFactoryThreadGroup,
  useFactoryThreadGroupOpen,
} from "./threadGroups";

interface AuthorRow {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

// The row under these controls opens its thread on click, key and drag.
const keepFromRow = (event: SyntheticEvent) => event.stopPropagation();

function Toggle({ group }: { readonly group: FactoryThreadGroup }) {
  const gt = useGT();
  const messages = useMessages();
  const { open, held, toggle } = useFactoryThreadGroupOpen(group);
  const shown = factoryThreadGroupShownCount(group);
  const label = (() => {
    if (group.kind === "scheduledTask") {
      const runs = factoryScheduledRunCount(shown, messages);
      return held
        ? gt`Earlier runs of this scheduled task (${{ runs }}), open while one of them is open`
        : open
          ? gt`Hide earlier runs of this scheduled task (${{ runs }})`
          : gt`Show earlier runs of this scheduled task (${{ runs }})`;
    }
    const count = factoryThreadGroupCount(shown, messages);
    return held
      ? gt`${{ count }} under this delivery, open while one of them is open or waits for you`
      : open
        ? gt`Hide ${{ count }} under this delivery`
        : gt`Show ${{ count }} under this delivery`;
  })();
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-disabled={held || undefined}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        if (!held) toggle();
      }}
      onPointerDown={keepFromRow}
      onKeyDown={keepFromRow}
      onDoubleClick={keepFromRow}
      className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-sm px-1 text-secondary-label text-xs hover:bg-sidebar-foreground/8 hover:text-foreground aria-disabled:cursor-default"
    >
      <FdDisclosureChevron open={open} />
      {shown}
    </button>
  );
}

/** Whether the thread is a delivery's author row, which carries the disclosure. */
export function useFactoryAuthorRow(environmentId: EnvironmentId, threadId: ThreadId): boolean {
  return useFactoryThreadGroup(scopeThreadRef(environmentId, threadId)) !== null;
}

/** The disclosure on a delivery's author row; nothing on any other row. */
export function FactoryThreadGroupToggle({ environmentId, threadId }: AuthorRow) {
  const group = useFactoryThreadGroup(scopeThreadRef(environmentId, threadId));
  return group === null ? null : <Toggle group={group} />;
}

/**
 * Where the author row's title starts, so the threads under it line up with titles: at the card's
 * content inset, or past the project icon of a slim or folder row.
 */
export type FactoryThreadGroupInset = "card" | "afterIcon";

const INSET_CLASS_NAME: Record<FactoryThreadGroupInset, string> = {
  card: "pl-(--sidebar-row-content-inset)",
  afterIcon: "pl-9",
};

function RoleMark({ label }: { readonly label: FactoryGroupedThreadLabel }) {
  const Icon =
    label.kind === "attempt" ? HammerIcon : label.kind === "run" ? HistoryIcon : ScanSearchIcon;
  return <Icon aria-hidden data-role-mark={label.kind} className="size-3.5 shrink-0" />;
}

function Rows({
  group,
  inset,
  onOpen,
}: {
  readonly group: FactoryThreadGroup;
  readonly inset: FactoryThreadGroupInset;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { open, routeThreadId } = useFactoryThreadGroupOpen(group);
  if (!open) return null;
  return (
    <ul
      role="group"
      aria-label={
        group.kind === "scheduledTask"
          ? gt`Earlier runs of this scheduled task`
          : gt`Threads under this delivery`
      }
      className="mt-px flex flex-col"
    >
      {group.threads.map((thread) => {
        const active = thread.threadId === routeThreadId;
        const label = factoryGroupedThreadLabel(thread.label, messages);
        return (
          <li key={thread.threadId} className="list-none">
            <SharedTooltipTrigger
              side="right"
              label={label}
              render={
                <button
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpen(scopeThreadRef(group.environmentId, thread.threadId));
                  }}
                  onPointerDown={keepFromRow}
                  onKeyDown={keepFromRow}
                  className={cn(
                    "flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md pr-2 text-left text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                    INSET_CLASS_NAME[inset],
                    active && "bg-sidebar-row-hover text-sidebar-foreground",
                  )}
                />
              }
            >
              <RoleMark label={thread.label} />
              <span className="min-w-0 flex-1 truncate">{label}</span>
              {thread.waitsOnOwner ? (
                <CircleDotIcon
                  role="img"
                  aria-label={gt`Waiting for you`}
                  className="size-3 shrink-0 text-warning-foreground"
                />
              ) : null}
            </SharedTooltipTrigger>
          </li>
        );
      })}
    </ul>
  );
}

/** The threads under a delivery's author row while its disclosure is open. */
export function FactoryThreadGroupRows({
  environmentId,
  threadId,
  inset,
  onOpen,
}: AuthorRow & {
  readonly inset: FactoryThreadGroupInset;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const group = useFactoryThreadGroup(scopeThreadRef(environmentId, threadId));
  return group === null ? null : <Rows group={group} inset={inset} onOpen={onOpen} />;
}

function useGroupedLabelText(environmentId: EnvironmentId, threadId: ThreadId): string | null {
  const messages = useMessages();
  const label = useFactoryGroupedThreadLabel(scopeThreadRef(environmentId, threadId));
  return label === null ? null : factoryGroupedThreadLabel(label, messages);
}

/**
 * A line under a search result's title for a thread that sits under its delivery's author row, so
 * where search lists it on its own it still says who reviewed what; nothing for any other thread.
 * `id` lets the result name it in its accessible description.
 */
export function FactoryGroupedThreadLabel({
  id,
  environmentId,
  threadId,
}: AuthorRow & { readonly id: string }) {
  const label = useGroupedLabelText(environmentId, threadId);
  return label === null ? null : (
    <span id={id} className="truncate text-secondary-label text-xs">
      {label}
    </span>
  );
}

/** A palette row's description, led by the thread's label when it sits under an author row. */
export function FactoryGroupedThreadDescription({
  environmentId,
  threadId,
  children,
}: AuthorRow & { readonly children: ReactNode }) {
  const label = useGroupedLabelText(environmentId, threadId);
  if (label === null) return children;
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="min-w-0 shrink truncate">{label}</span>
      {children === null ? null : (
        <>
          <span aria-hidden className="shrink-0 text-muted-foreground/50">
            ·
          </span>
          {children}
        </>
      )}
    </span>
  );
}
