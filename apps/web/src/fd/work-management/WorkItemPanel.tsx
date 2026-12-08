import { type ReactNode, type RefObject, useEffect, useRef } from "react";

import { closeWorkToastsAbove, WorkToastAnchor } from "./useWorkToasts";

/**
 * The open item's column; a flex column so the detail's aside shrinks to it and scrolls. It takes
 * the full width of a narrow `@container/work` ancestor, the Work area. `toastAnchor` lets the
 * caller raise its own toasts above the panel, where the item's are.
 */
export function WorkItemPanel({
  children,
  toastAnchor: callerAnchor,
}: {
  readonly children: ReactNode;
  readonly toastAnchor?: RefObject<HTMLDivElement | null>;
}) {
  const ownAnchor = useRef<HTMLDivElement>(null);
  const toastAnchor = callerAnchor ?? ownAnchor;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleanup only: toasts above the panel must not outlive it
  useEffect(() => {
    const anchor = toastAnchor.current;
    return () => {
      if (anchor !== null) closeWorkToastsAbove(anchor);
    };
  }, [toastAnchor]);
  return (
    <div className="flex w-[min(32rem,45%)] min-h-0 shrink-0 flex-col border-l @max-[52rem]/work:w-full @max-[52rem]/work:border-l-0">
      <WorkToastAnchor value={toastAnchor}>{children}</WorkToastAnchor>
      {/* mt-auto keeps the anchor at the panel's bottom edge when the item is shorter than the panel. */}
      <div ref={toastAnchor} aria-hidden className="mt-auto h-0 shrink-0" />
    </div>
  );
}
