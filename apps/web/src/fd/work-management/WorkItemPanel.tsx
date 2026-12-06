import { type ReactNode, useRef } from "react";

import { WorkToastAnchor } from "./useWorkToasts";

/**
 * The open item's column; a flex column so the detail's aside shrinks to it and scrolls. It takes
 * the full width of a narrow `@container/work` ancestor, the Work area.
 */
export function WorkItemPanel({ children }: { readonly children: ReactNode }) {
  const toastAnchor = useRef<HTMLDivElement>(null);
  return (
    <div className="flex w-[min(32rem,45%)] min-h-0 shrink-0 flex-col border-l @max-[52rem]/work:w-full @max-[52rem]/work:border-l-0">
      <WorkToastAnchor value={toastAnchor}>{children}</WorkToastAnchor>
      {/* mt-auto keeps the anchor at the panel's bottom edge when the item is shorter than the panel. */}
      <div ref={toastAnchor} aria-hidden className="mt-auto h-0 shrink-0" />
    </div>
  );
}
