import { Settings2Icon } from "lucide-react";
import type { ReactNode } from "react";

import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { Button } from "../../components/ui/button";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";

/**
 * The header the fd pages (Work, Factory) share: the title or breadcrumb at the left and the page's
 * actions at the right, in one order: its primary action, refresh, then its settings. The row is
 * as wide as the page's expanded content column, or the whole page when `wide`, so the actions
 * line up with the content's edge.
 */
export function FdPageHeader({
  title,
  primary,
  refresh,
  settings,
  wide = false,
}: {
  readonly title: ReactNode;
  readonly wide?: boolean;
  readonly primary?: ReactNode;
  readonly refresh?: ReactNode;
  readonly settings?: FdPageSettings | undefined;
}) {
  return (
    <WorkspacePageHeader electron={isElectron} className="bg-background">
      {/* The column's text edge: the expanded container's width less its padding beyond the gutter. */}
      <div
        className={cn(
          "mx-auto flex w-full min-w-0 items-center gap-3 px-2 sm:px-1",
          !wide && "max-w-[69.5rem]",
        )}
      >
        <div className="min-w-0 flex-1">{title}</div>
        <div className="flex shrink-0 items-center gap-1.5" data-fd-page-actions>
          {primary}
          {refresh}
          {settings === undefined ? null : <FdPageSettingsButton {...settings} />}
        </div>
      </div>
    </WorkspacePageHeader>
  );
}

export interface FdPageSettings {
  /** What the button opens, said in its tooltip and to assistive tech. */
  readonly label: string;
  readonly onOpen: () => void;
}

function FdPageSettingsButton({ label, onOpen }: FdPageSettings) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            data-fd-page-action="settings"
            onClick={onOpen}
          />
        }
      >
        <Settings2Icon aria-hidden />
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

/** The header's refresh: busy while its page reads again. */
export function FdPageRefreshButton({
  label,
  refreshing,
  title,
  disabled = false,
  onClick,
}: {
  readonly label: string;
  readonly refreshing: boolean;
  readonly title?: string | undefined;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={label}
      aria-busy={refreshing || undefined}
      title={title}
      disabled={disabled}
      data-fd-page-action="refresh"
      onClick={onClick}
    >
      <RefreshIcon size="md" refreshing={refreshing} />
    </Button>
  );
}

/** A list's toolbar and its applied filters, which stay in view while the list scrolls. */
export function FdPageControls({ children }: { readonly children: ReactNode }) {
  return (
    // Above z-10: list rows, cards and their controls raise parts to z-10 over their click target.
    <div
      data-fd-page-controls=""
      className="sticky top-0 z-20 -mx-2 -mt-3 -mb-2 flex flex-col gap-2 bg-background px-2 pt-3 pb-2"
    >
      {children}
    </div>
  );
}
