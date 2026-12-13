import { T } from "gt-react";
import { CircleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Alert, AlertAction, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { Skeleton } from "../../components/ui/skeleton";
import { cn } from "../../lib/utils";

/**
 * The states the fd surfaces (Work, Factory, the assistant) share, so a failed read, a first load,
 * an empty list and a notice look and read the same on each.
 */

/** A read the surface stands on failed: what failed in one sentence, and Retry to read it again. */
export function FdFailure({
  message,
  onRetry,
  retrying = false,
  className,
}: {
  message: ReactNode;
  onRetry: () => void;
  retrying?: boolean;
  className?: string;
}) {
  return (
    <Alert variant="error" className={className} data-fd-state="failure">
      <CircleAlertIcon />
      <AlertDescription>{message}</AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline" disabled={retrying} onClick={onRetry}>
          <T>Retry</T>
        </Button>
      </AlertAction>
    </Alert>
  );
}

/** An error under the control or section it is about, in one size, announced when it appears. */
export function FdInlineError({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <p role="alert" className={cn("text-destructive text-xs", className)} data-fd-state="error">
      {children}
    </p>
  );
}

/** A list's first load, drawn in the rows' own geometry so the list does not jump when it lands. */
export function FdListGhost({ rows = 4, label }: { rows?: number; label: string }) {
  return (
    <div className="space-y-0.5" aria-busy aria-label={label} data-fd-state="list-loading">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-start gap-2 px-3 py-2.5">
          <Skeleton className="mt-0.5 size-4" shape="pill" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className={cn("h-3.5", index % 2 === 0 ? "w-3/5" : "w-2/5")} />
            <Skeleton className="h-2.5 w-1/4" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** A section's first load: a skeleton of the section's height, `className` setting it. */
export function FdSectionLoading({
  label,
  className,
  "data-testid": testId,
}: {
  label: string;
  className?: string;
  "data-testid"?: string;
}) {
  return (
    <div
      className="space-y-2"
      aria-busy
      aria-label={label}
      data-fd-state="section-loading"
      data-testid={testId}
    >
      <Skeleton className="h-4 w-2/5" />
      <Skeleton className={cn("h-24 w-full", className)} shape="card" />
    </div>
  );
}

/** What is empty, what fills it, and the one action that does. */
export function FdEmpty({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Empty data-fd-state="empty">
      {icon === undefined ? null : <EmptyMedia variant="icon">{icon}</EmptyMedia>}
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {action === undefined ? null : <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

/** What cannot be done here and why, such as a disconnected server or a missing permission. */
export function FdNotice({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p
      role="status"
      className={cn("text-muted-foreground text-xs", className)}
      data-fd-state="notice"
    >
      {children}
    </p>
  );
}
