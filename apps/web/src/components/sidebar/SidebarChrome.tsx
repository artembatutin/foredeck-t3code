import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChartNoAxesColumnIcon,
  GiftIcon,
  MessageSquareIcon,
  SettingsIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useGT } from "gt-react";
import { memo } from "react";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";

import { useAtomValue } from "@effect/atom-react";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { shortcutLabelForCommand } from "../../keybindings";
import {
  navigateHistory,
  useCanNavigateHistory,
  type HistoryDirection,
} from "../../navigationHistory";
import { hasMcpFailuresAtom } from "../../state/presentation";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useWrappedUnopened } from "../../state/wrappedNotice";
import { cn } from "../../lib/utils";
import { usePullRequestsSupported } from "../../state/environments";
import { FactorySidebarItem } from "~/fd/factory";
import { settingsNavigationFor, WorkSidebarItem } from "~/fd/work-management";
import {
  resolveEnvironmentIdentificationPillLabel,
  resolveSidebarStageBackdropVariant,
  SidebarStageBackdrop,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  SidebarFooter,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebarMobile,
} from "../ui/sidebar";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { isAppModalPage, isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";
import { SidebarUpdateArchitectureWarning } from "./SidebarUpdatePill";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
}: {
  isElectron: boolean;
}) {
  const stageLabel = useEnvironmentStageLabel();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const gt = useGT();
  const backdropVariant = resolveSidebarStageBackdropVariant(
    stageLabel,
    environmentIdentificationMode,
  );
  const pillLabel =
    environmentIdentificationMode === "pill"
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;

  return (
    <div
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 pr-3",
        isElectron && "drag-region",
      )}
    >
      {backdropVariant ? <SidebarStageBackdrop variant={backdropVariant} /> : null}
      <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
        <SidebarTrigger
          variant={backdropVariant ? "media-navigation" : "ghost"}
          className="relative top-auto translate-y-0"
          aria-label={gt`Toggle main sidebar`}
        />
      </div>
      <div className="relative z-10 flex h-8 min-w-0 flex-1 flex-wrap content-start items-center gap-x-2 overflow-hidden py-0.5">
        {isElectron ? (
          <div className="ml-[var(--workspace-titlebar-content-left)] hidden shrink-0 items-center md:flex">
            <HistoryNavigationButton direction="back" onBackdrop={backdropVariant !== null} />
            <HistoryNavigationButton direction="forward" onBackdrop={backdropVariant !== null} />
          </div>
        ) : null}
        {pillLabel ? (
          <div className="ml-1 flex h-7 items-center">
            <Badge data-environment-identification="pill" size="sm" variant="secondary">
              {pillLabel}
            </Badge>
          </div>
        ) : null}
      </div>
    </div>
  );
});

export function SidebarBrandWidthProbe({
  isElectron,
  onWidthChange,
}: {
  isElectron: boolean;
  onWidthChange: (width: number) => void;
}) {
  const observeWidth = (probe: HTMLDivElement) => {
    return observeResize(probe, ([entry]) => {
      if (entry) onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 flex w-max border-r border-transparent pr-3"
      ref={observeWidth}
    >
      <div className="ml-[var(--workspace-titlebar-content-left)] flex">
        {isElectron ? <div className="w-[calc(2*var(--workspace-titlebar-control-size))]" /> : null}
      </div>
    </div>
  );
}

function HistoryNavigationButton({
  direction,
  onBackdrop,
}: {
  direction: HistoryDirection;
  onBackdrop: boolean;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const enabled = useCanNavigateHistory(direction);
  const gt = useGT();
  const label = direction === "back" ? gt`Go back` : gt`Go forward`;
  const shortcutLabel = shortcutLabelForCommand(
    keybindings,
    direction === "back" ? "navigation.back" : "navigation.forward",
  );
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          className={cn(
            "[-webkit-app-region:no-drag]",
            onBackdrop && "relative top-auto translate-y-0",
          )}
          disabled={!enabled}
          onClick={() => navigateHistory(direction)}
          size="icon-sm"
          variant={onBackdrop ? "media-navigation" : "ghost"}
        />
      }
      label={
        <>
          {label}
          {shortcutLabel ? ` (${shortcutLabel})` : ""}
        </>
      }
      side="bottom"
    >
      <Icon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

function SidebarUtilityItem({
  icon,
  label,
  onClick,
  isActive = false,
  className,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  isActive?: boolean;
  className?: string;
}) {
  return (
    // Shrinks only when the footer row runs out of room.
    <SidebarMenuItem className={cn("min-w-0 *:max-w-full", className)}>
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton aria-label={label} isActive={isActive} onClick={onClick} size="icon">
            {icon}
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}

const SidebarUtilityMenu = memo(function SidebarUtilityMenu() {
  const navigate = useNavigate();
  const router = useRouter();
  const navigateToMainApp = useNavigateToMainApp();
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const isOnThreads = useLocation({
    select: ({ pathname }) => !isSidebarUtilityPage(pathname) && !isAppModalPage(pathname),
  });
  const isOnPullRequests = useLocation({
    select: (location) => location.pathname === "/pull-requests",
  });
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const isWrappedUnopened = useWrappedUnopened();
  const pullRequestsSupported = usePullRequestsSupported();
  const [hiddenEntries] = useHiddenNavigationEntries();
  const closeMobileSidebar = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };
  const handlePullRequestsClick = () => {
    // Navigating again would drop the open pull request from the URL.
    if (isOnPullRequests) return;
    closeMobileSidebar();
    void navigate({
      to: "/pull-requests",
      search: readPullRequestListPreferences(),
    });
  };
  const handleSettingsClick = () => {
    closeMobileSidebar();
    void navigate(settingsNavigationFor(router));
  };

  const handleUsageClick = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
    void navigate({ to: "/usage" });
  };

  const handleWrappedClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/wrapped" });
  };

  const handleThreadsClick = () => {
    if (isOnThreads) return;
    closeMobileSidebar();
    void navigateToMainApp();
  };

  return (
    // fd: the same entries on every page, so each stays where it was when switching between them.
    // A plain list, without SidebarMenu's gap, so all six fit the narrowest sidebar.
    <ul className="flex w-full min-w-0 items-center @max-[14.5rem]:has-[[data-host-pressure]]:[&_[data-size=icon]]:max-w-6">
      <SidebarUtilityItem
        icon={<MessageSquareIcon />}
        label={gt`Threads`}
        isActive={isOnThreads}
        onClick={handleThreadsClick}
      />
      {pullRequestsSupported && !hiddenEntries.includes("pullRequests") ? (
        <SidebarUtilityItem
          icon={<PullRequestGlyph.pullRequest />}
          label={gt`Pull requests`}
          isActive={isOnPullRequests}
          onClick={handlePullRequestsClick}
        />
      ) : null}
      <WorkSidebarItem />
      <FactorySidebarItem />
      {!hiddenEntries.includes("usage") ? (
        <SidebarUtilityItem
          icon={<ChartNoAxesColumnIcon />}
          label={gt`Usage`}
          onClick={handleUsageClick}
        />
      ) : null}
      {/* fd: only until the year is opened; the command palette keeps the way back to it. */}
      {isWrappedUnopened ? (
        <SidebarUtilityItem
          icon={
            <>
              <GiftIcon />
              <span
                aria-hidden
                className="absolute right-1 top-1 size-2 rounded-full bg-primary ring-2 ring-sidebar"
              />
            </>
          }
          label={gt`Wrapped 2026`}
          onClick={handleWrappedClick}
        />
      ) : null}
      <SidebarThreadUndoNotice />
      <SidebarHostPressureWarning />
      <SidebarUtilityItem
        icon={
          <>
            <SettingsIcon />
            {hasMcpFailures ? (
              <span
                aria-hidden
                className="absolute right-1 top-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
              />
            ) : null}
          </>
        }
        label={gt`Settings`}
        onClick={handleSettingsClick}
        // Pushes right on its own; after an item that holds the auto margin it sits beside it.
        className="ms-auto [.ms-auto~&]:ms-0"
      />
    </ul>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter({
  isElectron,
}: {
  isElectron: boolean;
}) {
  return (
    <div className="border-t border-sidebar-border/60 pt-1">
      <SidebarFooter className="@container">
        {/* Half the footer's gap: the icon buttons below already have space above their icons. */}
        <div className="-mb-1 flex flex-col gap-2 empty:hidden">
          <SidebarProviderUpdatePill />
          <SidebarUpdateArchitectureWarning />
        </div>
        <div className={cn(isElectron && "drag-region")}>
          <SidebarUtilityMenu />
        </div>
      </SidebarFooter>
    </div>
  );
});
