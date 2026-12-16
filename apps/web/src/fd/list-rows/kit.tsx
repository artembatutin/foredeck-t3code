import { ArrowUpRightIcon, ChevronRightIcon } from "lucide-react";
import { type ComponentProps, createElement, type HTMLAttributes, type ReactNode } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";

// The fd button rule: panel and card actions `xs`, header icons `icon-sm`, row icons `icon-xs`,
// both dialog kinds' footers this size. Cancel is `outline`, delete and remove icons
// `ghost-destructive`. A card holds one filled button at most and never wraps: its least used
// move folds into its … menu. Focus rings are `ring-2`; row meta is `text-2xs`.
export const FD_DIALOG_BUTTON_SIZE = "sm";

/** What a state means to the viewer, which alone picks its badge's look, at the one size. */
export type FdTone = "neutral" | "active" | "attention" | "success" | "danger";

export const FD_TONE_BADGE_VARIANT = {
  neutral: "outline",
  active: "info",
  attention: "warning",
  success: "success",
  danger: "error",
} as const satisfies Record<FdTone, ComponentProps<typeof Badge>["variant"]>;

/** A tone as a small mark's fill and as quiet text, for state that is not a badge of its own. */
export const FD_TONE_MARK = {
  neutral: { dot: "bg-muted-foreground/70", text: "text-muted-foreground" },
  active: { dot: "bg-info", text: "text-info-foreground" },
  attention: { dot: "bg-warning", text: "text-warning-foreground" },
  success: { dot: "bg-success", text: "text-success-foreground" },
  danger: { dot: "bg-destructive", text: "text-destructive" },
} as const satisfies Record<FdTone, { dot: string; text: string }>;

export function FdToneBadge({
  tone,
  className,
  children,
}: {
  readonly tone: FdTone;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <Badge variant={FD_TONE_BADGE_VARIANT[tone]} className={className}>
      {children}
    </Badge>
  );
}

/**
 * The bordered card of the fd panels: one radius, padding and inner rhythm. Section titles go
 * through `WorkPanelSection` or `FdListSection`.
 */
export function FdCard({
  as = "div",
  className,
  ...props
}: HTMLAttributes<HTMLElement> & { readonly as?: "div" | "li" | "section" }) {
  return createElement(as, {
    ...props,
    className: cn("space-y-2 rounded-md border p-2", className),
  });
}

/** A row's icon-only move, named by a tooltip and to a screen reader. */
export function FdIconAction({
  label,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "size" | "aria-label"> & { readonly label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button variant="ghost" {...props} size="icon-xs" aria-label={label} />}
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * The chevron of every fd disclosure, pointing right when folded and down when open. Without
 * `open`, a parent's state turns it through `className` (a native `<details>`).
 */
export function FdDisclosureChevron({
  open,
  className,
}: {
  readonly open?: boolean;
  readonly className?: string;
}) {
  return (
    <ChevronRightIcon
      aria-hidden
      data-fd-disclosure-chevron=""
      className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-90", className)}
    />
  );
}

/** The glyph after a link that leaves the app. */
export const FdExternalLinkIcon = ArrowUpRightIcon;
