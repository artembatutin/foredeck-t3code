import { msg, useGT, useMessages, type Msg } from "gt-react";
import {
  AlarmClockIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  GaugeIcon,
  HandIcon,
  MessageCircleQuestionIcon,
  PlugIcon,
  PlugZapIcon,
  ShieldQuestionIcon,
  UnplugIcon,
} from "lucide-react";
import type { ComponentType } from "react";

import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { WorkingSpinner } from "~/fd/working-indicator";
import { cn } from "~/lib/utils";

type MarkIcon = ComponentType<{ className?: string }>;

// The unread convention: a dot, not a word, so the row keeps its age beside it.
const UnseenFinishIcon: MarkIcon = (props) => (
  <svg aria-hidden viewBox="0 0 24 24" fill="currentColor" {...props}>
    <circle cx="12" cy="12" r="5" />
  </svg>
);

// The stage strip's blocked mark, the diamond, on lucide's 24px grid so it sits beside its marks.
const DeliveryBlockedIcon: MarkIcon = (props) => (
  <svg aria-hidden viewBox="0 0 24 24" fill="currentColor" {...props}>
    <path d="M12 3 21 12 12 21 3 12Z" />
  </svg>
);

export type ThreadStatusMarkKind =
  | "connecting"
  | "reconnecting"
  | "offline"
  | "preparing"
  | "working"
  | "waiting"
  | "approval"
  | "input"
  | "action"
  | "limited"
  | "failed"
  | "woke"
  // A Factory delivery whose next move is the owner's, and a running delivery's stage; their
  // words are the delivery's own.
  | "delivery-yours"
  | "delivery-stage"
  // A finish the owner has not seen yet: a dot beside the row's age, never in its place.
  | "unread";

/**
 * The one mark of each thread status, at Work's status marks' size and stroke. Shape changes
 * wherever colour does, and no two words share both, so colour is never the only cue.
 */
export const THREAD_STATUS_MARKS: Record<
  ThreadStatusMarkKind,
  { readonly icon: MarkIcon; readonly className: string }
> = {
  connecting: { icon: PlugIcon, className: "text-muted-foreground" },
  reconnecting: { icon: PlugZapIcon, className: "text-muted-foreground" },
  offline: { icon: UnplugIcon, className: "text-muted-foreground" },
  preparing: { icon: WorkingSpinner, className: "text-muted-foreground" },
  working: { icon: WorkingSpinner, className: "text-info-foreground" },
  waiting: { icon: CircleDotDashedIcon, className: "text-muted-foreground" },
  approval: { icon: ShieldQuestionIcon, className: "text-warning-foreground" },
  input: { icon: MessageCircleQuestionIcon, className: "text-work-mark-violet" },
  // The agent waits on something the owner does outside the thread, so there is no question to open.
  action: { icon: HandIcon, className: "text-work-mark-violet" },
  limited: { icon: GaugeIcon, className: "text-warning-foreground" },
  failed: { icon: CircleAlertIcon, className: "text-error-foreground" },
  woke: { icon: AlarmClockIcon, className: "text-warning-foreground" },
  "delivery-yours": { icon: DeliveryBlockedIcon, className: "text-warning-foreground" },
  "delivery-stage": { icon: CircleDashedIcon, className: "text-muted-foreground" },
  unread: { icon: UnseenFinishIcon, className: "text-info-foreground" },
};

type OwnWordKind = Exclude<ThreadStatusMarkKind, "delivery-yours" | "delivery-stage">;

/** The word of each mark that has its own; a delivery's marks take the delivery's word. */
export const THREAD_STATUS_WORDS: Record<OwnWordKind, string | Msg> = {
  connecting: msg`Connecting`,
  reconnecting: msg`Reconnecting`,
  offline: msg`Offline`,
  preparing: msg({ context: "thread status" })`Setting up`,
  working: msg({ context: "thread status" })`Working`,
  waiting: msg({ context: "thread status" })`Waiting`,
  approval: msg({ context: "thread status: needs approval" })`Approval`,
  input: msg({ context: "thread status: needs user input" })`Input`,
  action: msg({
    context: "thread status: the agent waits until the user does something outside the thread",
  })`Needs you`,
  limited: msg({ context: "thread status: usage limited" })`Limited`,
  failed: msg({ context: "thread status" })`Failed`,
  woke: msg({ context: "thread status: woke from snooze" })`Woke`,
  // The unread dot's accessible name and tooltip; the row never shows it as a word.
  unread: msg({ context: "thread status: finished, not opened since" })`Finished, not seen yet`,
};

/** Whether a mark takes the row's age slot; the unread dot sits beside the age instead. */
export const threadStatusMarkReplacesAge = (kind: ThreadStatusMarkKind) => kind !== "unread";

export interface ThreadStatusMarkChoice {
  readonly kind: ThreadStatusMarkKind;
  readonly label: Msg | string;
}

/**
 * The mark a thread's row and rail icon show, most urgent first: its connection, its run, what it
 * asks of the owner, its failure, a snooze it woke from, its Factory delivery, then an unseen finish.
 */
export function threadStatusMark(input: {
  readonly status: ThreadListStatus;
  readonly isWoke: boolean;
  readonly isUnread: boolean;
  readonly factoryStatus: { readonly word: string; readonly tone: string } | null;
}): ThreadStatusMarkChoice | null {
  const { status, factoryStatus } = input;
  const own = (kind: OwnWordKind) => ({ kind, label: THREAD_STATUS_WORDS[kind] });
  switch (status) {
    case "connecting":
    case "reconnecting":
    case "offline":
    case "preparing":
    case "working":
    case "approval":
    case "input":
    case "action":
    case "limited":
    case "failed":
      return own(status);
    case "waiting":
      if (factoryStatus === null) return own("waiting");
      break;
    // Foredeck has no guest links, so a waiting guest is no status.
    case "request":
    case "ready":
      break;
  }
  if (input.isWoke) return own("woke");
  if (factoryStatus !== null) {
    return {
      kind: factoryStatus.tone === "yours" ? "delivery-yours" : "delivery-stage",
      label: factoryStatus.word,
    };
  }
  return input.isUnread ? own("unread") : null;
}

/** A thread status's mark; it sits beside or inside what names the status, so it is hidden. */
export function ThreadStatusMarkIcon(props: {
  kind: ThreadStatusMarkKind;
  className?: string | undefined;
}) {
  const { icon: Icon, className: tone } = THREAD_STATUS_MARKS[props.kind];
  return <Icon className={cn("size-3.5 shrink-0", tone, props.className)} />;
}

/** The unread dot beside a row's age, named and tooltipped since it has no word. */
export function UnseenFinishDot(props: { label: string; className?: string }) {
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={props.label}
          data-thread-status-mark="unread"
          className={cn("inline-flex shrink-0 align-middle", props.className)}
        />
      }
      label={props.label}
    >
      <ThreadStatusMarkIcon kind="unread" className="size-2.5" />
    </SharedTooltipTrigger>
  );
}

export interface ResolvedThreadStatusMark {
  readonly kind: ThreadStatusMarkKind;
  readonly label: string;
  readonly className: string;
}

/** A thread's mark with its word resolved and its tone, for a sidebar row; a goal's work reads Goal. */
export function resolveThreadStatusMark(
  input: Parameters<typeof threadStatusMark>[0] & { readonly goalActive: boolean },
  gt: ReturnType<typeof useGT>,
  messages: ReturnType<typeof useMessages>,
): ResolvedThreadStatusMark | null {
  const choice = threadStatusMark(input);
  if (choice === null) return null;
  const label =
    choice.kind === "working" && input.goalActive
      ? gt({ context: "thread status: working on a goal" })`Goal`
      : typeof choice.label === "string"
        ? choice.label
        : messages(choice.label);
  return { kind: choice.kind, label, className: THREAD_STATUS_MARKS[choice.kind].className };
}
