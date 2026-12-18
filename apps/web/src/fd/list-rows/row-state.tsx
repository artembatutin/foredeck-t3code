import type { ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { FD_TONE_MARK, type FdTone } from "./kit";

/** Only what waits, broke or ended well takes a colour; anything moving by itself reads as text. */
const PHRASE_TONE: Record<FdTone, string> = {
  attention: FD_TONE_MARK.attention.text,
  danger: FD_TONE_MARK.danger.text,
  success: FD_TONE_MARK.success.text,
  active: "text-foreground",
  neutral: "text-muted-foreground",
};

/**
 * What is happening with a row's item: one phrase in its tone, then why, on one line. The reason
 * gives way before the phrase does, and `detail` says it whole on hover.
 */
export function FdRowState({
  phrase,
  tone,
  lead,
  reason,
  link,
  detail,
  onPress,
}: {
  phrase: ReactNode;
  tone: FdTone;
  /** Before the phrase, such as how far a pipeline is. */
  lead?: ReactNode;
  reason?: ReactNode;
  /** After the rest, a link or control of its own. */
  link?: ReactNode;
  detail?: ReactNode;
  /** The row's own click, since a state with a `detail` takes the pointer for it. */
  onPress?: (() => void) | undefined;
}) {
  const said = (
    <>
      {lead}
      <span
        data-row-state-phrase=""
        className={cn("max-w-full shrink-0 truncate font-medium", PHRASE_TONE[tone])}
      >
        {phrase}
      </span>
      {reason == null ? null : (
        <span data-row-state-reason="" className="min-w-0 truncate">
          {reason}
        </span>
      )}
    </>
  );
  const className = "flex min-w-0 items-center gap-1.5";
  return (
    <span data-row-state={tone} className={className}>
      {detail == null ? (
        said
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={<span className={cn(className, "pointer-events-auto cursor-pointer")} />}
            onClick={onPress}
          >
            {said}
          </TooltipTrigger>
          <TooltipPopup>{detail}</TooltipPopup>
        </Tooltip>
      )}
      {link == null ? null : <span className="flex shrink-0 items-center">{link}</span>}
    </span>
  );
}
