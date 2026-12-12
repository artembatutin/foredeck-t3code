import {
  WORK_STATUS_LABELS,
  type WorkPriorityMark as WorkPriorityMarkKind,
  type WorkShownPriority,
  workPriorityMark,
} from "@t3tools/client-runtime/fd/work-management";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  WorkPriorityOption,
  WorkSourceKind,
  WorkStatus,
} from "@t3tools/contracts/fd/work-management";
import { msg, T, useMessages } from "gt-react";
import {
  BugIcon,
  ChevronDownIcon,
  ChevronsDownIcon,
  ChevronsUpIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleIcon,
  CircleSlashIcon,
  ContrastIcon,
  EqualIcon,
  FileTextIcon,
  GithubIcon,
  type LucideIcon,
  MinusIcon,
  ShieldCheckIcon,
  TicketIcon,
} from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import type { ComponentType, SVGProps } from "react";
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

type MarkIcon = ComponentType<SVGProps<SVGSVGElement>>;

// Drawn on lucide's 24px grid so they sit beside its marks; each cuts its glyph out of the fill.
const BlockerIcon: MarkIcon = (props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <path
      fillRule="evenodd"
      d="M7.86 2h8.28L22 7.86v8.28L16.14 22H7.86L2 16.14V7.86ZM6.5 10.5v3h11v-3Z"
    />
  </svg>
);

const CriticalIcon: MarkIcon = (props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <path
      fillRule="evenodd"
      d="M5.5 2h13A3.5 3.5 0 0 1 22 5.5v13a3.5 3.5 0 0 1-3.5 3.5h-13A3.5 3.5 0 0 1 2 18.5v-13A3.5 3.5 0 0 1 5.5 2Zm5 4v8h3V6Zm0 10v3h3v-3Z"
    />
  </svg>
);

/**
 * The one mark of each priority, at the status marks' size and stroke. Shape changes wherever
 * colour does, so neither carries it alone.
 */
export const PRIORITY_MARKS: Record<WorkPriorityMarkKind, { icon: MarkIcon; className: string }> = {
  blocker: { icon: BlockerIcon, className: "text-work-mark-red" },
  critical: { icon: CriticalIcon, className: "text-work-mark-red-orange" },
  high: { icon: ChevronsUpIcon, className: "text-work-mark-orange" },
  medium: { icon: EqualIcon, className: "text-work-mark-amber" },
  low: { icon: ChevronsDownIcon, className: "text-work-mark-blue" },
  lowest: { icon: ChevronDownIcon, className: "text-work-mark-slate" },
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

/**
 * A priority's mark, by its tracker's own name where it has one and its place in `scheme`; it
 * sits beside the priority's name, so it is hidden from assistive tech.
 */
export function WorkPriorityMark({
  priority,
  scheme,
  className,
}: {
  priority: WorkPriorityMarkKind | WorkShownPriority;
  scheme?: ReadonlyArray<WorkPriorityOption> | null | undefined;
  className?: string;
}) {
  const mark = typeof priority === "string" ? priority : workPriorityMark(priority, scheme);
  const { icon: Icon, className: tone } = PRIORITY_MARKS[mark];
  return (
    <Icon
      aria-hidden
      data-priority-mark={mark}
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
