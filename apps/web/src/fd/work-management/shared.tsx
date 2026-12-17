import {
  WORK_STATUS_LABELS,
  type WorkPriorityMark as WorkPriorityMarkKind,
  type WorkShownPriority,
  type WorkShownStatus,
  type WorkStatusMark as WorkStatusMarkKind,
  type WorkItemSignal,
  workItemSignalCancelled,
  workPriorityMark,
  workStatusMark,
} from "@t3tools/client-runtime/fd/work-management";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  WorkPriorityOption,
  WorkSourceKind,
  WorkStatus,
  WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";
import { msg, T, useMessages } from "gt-react";
import {
  BugIcon,
  ChevronDownIcon,
  ChevronsDownIcon,
  ChevronsUpIcon,
  CircleDashedIcon,
  CircleHelpIcon,
  CircleIcon,
  CircleXIcon,
  EqualIcon,
  FileTextIcon,
  GithubIcon,
  MinusIcon,
  ShieldCheckIcon,
  TicketIcon,
} from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import type { ComponentType, CSSProperties, SVGProps } from "react";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import type { FdTone } from "../list-rows";

export const STATUS_LABELS = WORK_STATUS_LABELS;

/** A row's signal tone: running is active, a cancelled delivery asks nothing, any other stop does. */
export const workItemSignalTone = (
  signal: WorkItemSignal,
  item: Parameters<typeof workItemSignalCancelled>[1],
): FdTone =>
  signal === "working" ? "active" : workItemSignalCancelled(signal, item) ? "neutral" : "attention";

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

const RING = <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="2" />;

// An in-progress status's ring holds a wedge from twelve o'clock, larger the further it has come.
const progressIcon =
  (wedge: string): MarkIcon =>
  (props) => (
    <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
      {RING}
      <path d={wedge} />
    </svg>
  );

const ProgressQuarterIcon = progressIcon("M12 12V6a6 6 0 0 1 6 6Z");
const ProgressHalfIcon = progressIcon("M12 12V6a6 6 0 0 1 0 12Z");
const ProgressThreeQuartersIcon = progressIcon("M12 12V6a6 6 0 1 1-6 6Z");

const ReviewIcon: MarkIcon = (props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    {RING}
    <circle cx="12" cy="12" r="5" />
  </svg>
);

const TestingIcon: MarkIcon = (props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    {RING}
    <path d="M12 5.5 18.5 12 12 18.5 5.5 12Z" />
  </svg>
);

const StatusBlockedIcon: MarkIcon = (props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <path fillRule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20ZM6.5 10.5v3h11v-3Z" />
  </svg>
);

const StatusDoneIcon: MarkIcon = (props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <path
      fillRule="evenodd"
      d="M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20ZM6.3 12.4l1.4-1.4 2.8 2.8 5.8-5.8 1.4 1.4-7.2 7.2Z"
    />
  </svg>
);

/**
 * The one mark of each status mark kind, at the priority marks' size and stroke. Shape changes
 * wherever colour does, so colour is never the only cue; `tone` tints the status's badge.
 */
export const STATUS_MARKS: Record<
  WorkStatusMarkKind,
  { icon: MarkIcon; className: string; tone: string }
> = {
  draft: {
    icon: CircleDashedIcon,
    className: "text-muted-foreground",
    tone: "var(--color-muted-foreground)",
  },
  todo: { icon: CircleIcon, className: "text-work-mark-slate", tone: "var(--work-mark-slate)" },
  "progress-quarter": {
    icon: ProgressQuarterIcon,
    className: "text-work-mark-amber",
    tone: "var(--work-mark-amber)",
  },
  "progress-half": {
    icon: ProgressHalfIcon,
    className: "text-work-mark-amber",
    tone: "var(--work-mark-amber)",
  },
  "progress-three-quarters": {
    icon: ProgressThreeQuartersIcon,
    className: "text-work-mark-amber",
    tone: "var(--work-mark-amber)",
  },
  review: { icon: ReviewIcon, className: "text-work-mark-violet", tone: "var(--work-mark-violet)" },
  testing: {
    icon: TestingIcon,
    className: "text-work-mark-violet",
    tone: "var(--work-mark-violet)",
  },
  blocked: {
    icon: StatusBlockedIcon,
    className: "text-work-mark-red",
    tone: "var(--work-mark-red)",
  },
  done: { icon: StatusDoneIcon, className: "text-work-mark-green", tone: "var(--work-mark-green)" },
  cancelled: {
    icon: CircleXIcon,
    className: "text-muted-foreground",
    tone: "var(--color-muted-foreground)",
  },
  unknown: {
    icon: CircleHelpIcon,
    className: "text-muted-foreground",
    tone: "var(--color-muted-foreground)",
  },
};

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

/**
 * A status's mark, by its tracker's own name where it has one and its place in `workflow`, or the
 * `mark` already picked; it sits beside the status's name, so it is hidden from assistive tech.
 */
export function WorkStatusMark(
  props: { className?: string | undefined } & (
    | { mark: WorkStatusMarkKind }
    | {
        status: WorkStatus | WorkShownStatus;
        workflow?: ReadonlyArray<Pick<WorkWorkflowStatus, "name" | "status">> | null | undefined;
      }
  ),
) {
  const mark = "mark" in props ? props.mark : workStatusMark(props.status, props.workflow);
  const { icon: Icon, className: tone } = STATUS_MARKS[mark];
  return (
    <Icon
      aria-hidden
      data-status-mark={mark}
      className={cn("size-3.5 shrink-0", tone, props.className)}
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

/** A status's name: the tracker's own where it has one. */
export const workStatusName = (
  status: WorkShownStatus,
  messages: ReturnType<typeof useMessages>,
): string => status.name ?? messages(STATUS_LABELS[status.status]);

/** A status's name in its mark's colour: the tracker's name where it has one. */
export function WorkStatusBadge({
  status,
  workflow,
}: {
  status: WorkStatus | WorkShownStatus;
  workflow?: ReadonlyArray<Pick<WorkWorkflowStatus, "name" | "status">> | null | undefined;
}) {
  const messages = useMessages();
  const shown = typeof status === "string" ? { status } : status;
  const mark = workStatusMark(shown, workflow);
  const { tone } = STATUS_MARKS[mark];
  return (
    <Badge variant="label" style={{ "--label": tone } as CSSProperties}>
      <WorkStatusMark mark={mark} className="size-3" />
      {shown.name ?? messages(STATUS_LABELS[shown.status])}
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
