import { WORK_STATUS_LABELS } from "@t3tools/client-runtime/fd/work-management";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  WorkPriority,
  WorkSourceKind,
  WorkStatus,
} from "@t3tools/contracts/fd/work-management";
import { msg, T, useMessages } from "gt-react";
import {
  BugIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleIcon,
  CircleSlashIcon,
  ContrastIcon,
  FileTextIcon,
  GithubIcon,
  type LucideIcon,
  MinusIcon,
  ShieldCheckIcon,
  SignalHighIcon,
  SignalLowIcon,
  SignalMediumIcon,
  TicketIcon,
} from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/utils";

export const STATUS_LABELS = WORK_STATUS_LABELS;

const STATUS_VARIANTS: Record<
  WorkStatus,
  "outline" | "info" | "success" | "secondary" | "warning"
> = {
  todo: "outline",
  in_progress: "info",
  done: "success",
  cancelled: "secondary",
  unknown: "warning",
};

interface WorkMark {
  readonly icon: LucideIcon;
  readonly className: string;
}

/** The one mark of each status kind; each differs in shape, so colour is never the only cue. */
export const STATUS_MARKS: Record<WorkStatus, WorkMark> = {
  todo: { icon: CircleIcon, className: "text-muted-foreground" },
  // Contrast's half is an outline in lucide; filling it makes the half-done circle.
  in_progress: { icon: ContrastIcon, className: "text-info [&_path]:fill-current" },
  done: { icon: CircleCheckIcon, className: "text-success" },
  cancelled: { icon: CircleSlashIcon, className: "text-muted-foreground" },
  unknown: { icon: CircleHelpIcon, className: "text-warning" },
};

/** The one mark of each priority, bars rising with it. */
export const PRIORITY_MARKS: Record<WorkPriority | "none", WorkMark> = {
  high: { icon: SignalHighIcon, className: "text-warning" },
  medium: { icon: SignalMediumIcon, className: "text-foreground" },
  low: { icon: SignalLowIcon, className: "text-muted-foreground" },
  none: { icon: MinusIcon, className: "text-muted-foreground" },
};

/** A status kind's mark; it sits beside the status's name, so it is hidden from assistive tech. */
export function WorkStatusMark({ status, className }: { status: WorkStatus; className?: string }) {
  const { icon: Icon, className: tone } = STATUS_MARKS[status];
  return (
    <Icon
      aria-hidden
      data-status-mark={status}
      className={cn("size-3.5 shrink-0", tone, className)}
    />
  );
}

/** A priority's mark; it sits beside the priority's name, so it is hidden from assistive tech. */
export function WorkPriorityMark({
  priority,
  className,
}: {
  priority: WorkPriority | "none";
  className?: string;
}) {
  const { icon: Icon, className: tone } = PRIORITY_MARKS[priority];
  return (
    <Icon
      aria-hidden
      data-priority-mark={priority}
      className={cn("size-3.5 shrink-0", tone, className)}
    />
  );
}

export function WorkStatusBadge({ status, label }: { status: WorkStatus; label?: string }) {
  const messages = useMessages();
  return (
    <Badge variant={STATUS_VARIANTS[status]}>
      <WorkStatusMark status={status} className="size-3" />
      {label ?? messages(STATUS_LABELS[status])}
    </Badge>
  );
}

export const SOURCE_KIND_LABELS: Record<WorkSourceKind, string> = {
  markdown: "Markdown",
  github: "GitHub",
  jira: "Jira",
  sentry: "Sentry",
  "code-quality": "SonarQube",
};

export function WorkSourceGlyph({ kind, className }: { kind: WorkSourceKind; className?: string }) {
  const Icon =
    kind === "github"
      ? GithubIcon
      : kind === "jira"
        ? TicketIcon
        : kind === "sentry"
          ? BugIcon
          : kind === "code-quality"
            ? ShieldCheckIcon
            : FileTextIcon;
  return <Icon aria-label={SOURCE_KIND_LABELS[kind]} className={className ?? "size-4 shrink-0"} />;
}

/** The message a failed Work command shows: the server's own text, never a stack. */
export function workCommandError(result: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}): string {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : m(msg("The Work request failed."));
}

/** Shown where a session paired before Work cannot read it; passive surfaces show nothing. */
export function WorkRepairNotice() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <T>This connection cannot read Work</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>
            It was paired before Work existed. Pair this device again from a session that has Work
            access to grant it.
          </T>
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
