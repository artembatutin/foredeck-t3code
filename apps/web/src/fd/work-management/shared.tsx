import { WORK_STATUS_LABELS } from "@t3tools/client-runtime/fd/work-management";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { WorkSourceKind, WorkStatus } from "@t3tools/contracts/fd/work-management";
import { msg, T, useMessages } from "gt-react";
import { BugIcon, FileTextIcon, GithubIcon, ShieldCheckIcon, TicketIcon } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { m } from "../../i18n/messages";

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

/** A dot in the colour `WorkStatusBadge` gives each Work status. */
const STATUS_DOTS: Record<WorkStatus, string> = {
  todo: "border border-muted-foreground/60",
  in_progress: "bg-info",
  done: "bg-success",
  cancelled: "bg-muted-foreground/50",
  unknown: "bg-warning",
};

export function WorkStatusDot({ status }: { status: WorkStatus }) {
  return <span aria-hidden className={`size-2 shrink-0 rounded-full ${STATUS_DOTS[status]}`} />;
}

export function WorkStatusBadge({ status, label }: { status: WorkStatus; label?: string }) {
  const messages = useMessages();
  return (
    <Badge variant={STATUS_VARIANTS[status]}>{label ?? messages(STATUS_LABELS[status])}</Badge>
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
