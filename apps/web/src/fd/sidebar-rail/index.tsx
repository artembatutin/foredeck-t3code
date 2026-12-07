import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { PenIcon, SettingsIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { memo } from "react";

import { ProjectFavicon, type ProjectFaviconProject } from "~/components/ProjectFavicon";
import {
  hasUnseenCompletion,
  resolveSidebarRowStatus,
  resolveThreadLastVisitedAt,
  type SidebarThreadStatus,
} from "~/components/Sidebar.logic";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/components/ui/tooltip";
import { useFactoryThreadStatus } from "~/fd/factory";
import { settingsNavigationFor } from "~/fd/work-management";
import { cn } from "~/lib/utils";
import { useUiStateStore } from "~/uiStateStore";

const STATUS_DOTS: Partial<
  Record<SidebarThreadStatus, { readonly label: string | Msg; readonly className: string }>
> = {
  preparing: {
    label: msg({ context: "thread status" })`Setting up`,
    className: "bg-info-foreground",
  },
  working: {
    label: msg({ context: "thread status" })`Working`,
    className: "bg-info-foreground",
  },
  waiting: {
    label: msg({ context: "thread status" })`Waiting`,
    className: "bg-muted-foreground",
  },
  approval: {
    label: msg({ context: "thread status" })`Needs approval`,
    className: "bg-warning-foreground",
  },
  input: {
    label: msg({ context: "thread status" })`Needs input`,
    className: "bg-indigo-600 dark:bg-indigo-300",
  },
  request: {
    label: msg({ context: "thread status, a guest request is pending" })`Request`,
    className: "bg-guest-foreground",
  },
  limited: {
    label: msg({ context: "thread status, a usage limit was reached" })`Limited`,
    className: "bg-warning-foreground",
  },
  failed: { label: msg({ context: "thread status" })`Failed`, className: "bg-error-foreground" },
};
const DONE_DOT = {
  label: msg({ context: "thread status" })`Done`,
  className: "bg-success-foreground",
};

const railButtonClassName =
  "relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground outline-none transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function RailTooltip(props: { label: ReactNode; children: React.ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={props.children} />
      <TooltipPopup side="right">{props.label}</TooltipPopup>
    </Tooltip>
  );
}

const RailThread = memo(function RailThread(props: {
  thread: EnvironmentThreadShell;
  threadKey: string;
  isActive: boolean;
  project: ProjectFaviconProject | null;
  projectName: string | null;
  onActivate: (ref: ScopedThreadRef) => void;
}) {
  const { thread } = props;
  const gt = useGT();
  const messages = useMessages();
  const localLastVisitedAt = useUiStateStore(
    (state) => state.threadLastVisitedAtById[props.threadKey],
  );
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);
  const status = resolveSidebarRowStatus({ ...thread, lastVisitedAt });
  const factoryStatus = useFactoryThreadStatus(thread.environmentId, thread.id);
  const ownDot = status === "waiting" && factoryStatus !== null ? undefined : STATUS_DOTS[status];
  const dot =
    ownDot ??
    (factoryStatus !== null
      ? {
          label: factoryStatus.word,
          className:
            factoryStatus.tone === "yours" ? "bg-warning-foreground" : "bg-muted-foreground",
        }
      : hasUnseenCompletion({ ...thread, lastVisitedAt })
        ? DONE_DOT
        : null);
  const title = thread.title.trim() || gt`New thread`;
  const label = [title, props.projectName, dot ? messages(dot.label) : null]
    .filter(Boolean)
    .join(", ");

  return (
    <li className="list-none">
      <RailTooltip
        label={
          <span className="flex max-w-64 flex-col">
            <span className="truncate font-medium">{title}</span>
            {props.projectName || thread.branch ? (
              <span className="truncate text-muted-foreground">
                {[props.projectName, thread.branch].filter(Boolean).join(" · ")}
              </span>
            ) : null}
          </span>
        }
      >
        <button
          type="button"
          aria-label={label}
          aria-current={props.isActive ? "page" : undefined}
          data-sidebar-rail-thread={props.threadKey}
          onClick={() => props.onActivate(scopeThreadRef(thread.environmentId, thread.id))}
          className={cn(
            railButtonClassName,
            props.isActive &&
              "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-sidebar-border/70 light:ring-inset before:absolute before:inset-y-2 before:-left-2 before:w-0.5 before:rounded-full before:bg-primary",
          )}
        >
          {props.project ? (
            <ProjectFavicon project={props.project} className="size-5" />
          ) : (
            <span aria-hidden className="text-xs font-semibold">
              {(props.projectName ?? title).slice(0, 1).toUpperCase()}
            </span>
          )}
          {dot ? (
            <span
              aria-hidden
              className={cn(
                "absolute top-1 right-1 size-2 rounded-full ring-2 ring-sidebar",
                dot.className,
              )}
            />
          ) : null}
        </button>
      </RailTooltip>
    </li>
  );
});

/** The collapsed sidebar: one icon per open thread, so switching never needs the full sidebar. */
export const SidebarThreadRail = memo(function SidebarThreadRail(props: {
  threads: readonly EnvironmentThreadShell[];
  activeThreadKey: string | null;
  projectByKey: ReadonlyMap<string, ProjectFaviconProject>;
  projectDisplayNameByKey: ReadonlyMap<string, string>;
  isElectron: boolean;
  onNewThread: (event: ReactMouseEvent) => void;
  onThreadActivate: (ref: ScopedThreadRef) => void;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const gt = useGT();
  return (
    <TooltipProvider delay={300}>
      <nav
        aria-label={gt`Threads`}
        data-sidebar-rail=""
        className="flex min-h-0 flex-1 flex-col items-center"
      >
        {/* Keeps the window controls and the sidebar toggle clear, and drags the window. */}
        <div
          className={cn(
            "h-[var(--workspace-topbar-height)] w-full shrink-0",
            props.isElectron && "drag-region",
          )}
        />
        <div className="flex w-full shrink-0 justify-center pb-1">
          <RailTooltip label={gt`New thread`}>
            <button
              type="button"
              aria-label={gt`New thread`}
              onClick={props.onNewThread}
              className={railButtonClassName}
            >
              <PenIcon className="size-4" />
            </button>
          </RailTooltip>
        </div>
        <ul className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto py-2 [scrollbar-width:none]">
          {props.threads.map((thread) => {
            const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
            const projectKey = `${thread.environmentId}:${thread.projectId}`;
            return (
              <RailThread
                key={threadKey}
                thread={thread}
                threadKey={threadKey}
                isActive={threadKey === props.activeThreadKey}
                project={props.projectByKey.get(projectKey) ?? null}
                projectName={props.projectDisplayNameByKey.get(projectKey) ?? null}
                onActivate={props.onThreadActivate}
              />
            );
          })}
        </ul>
        <div className="flex w-full shrink-0 justify-center border-t border-sidebar-border/60 py-2">
          <RailTooltip label={gt`Settings`}>
            <button
              type="button"
              aria-label={gt`Settings`}
              onClick={() => void navigate(settingsNavigationFor(router))}
              className={railButtonClassName}
            >
              <SettingsIcon className="size-4" />
            </button>
          </RailTooltip>
        </div>
      </nav>
    </TooltipProvider>
  );
});
