import { type ReactNode, useRef } from "react";

import { WorkToastAnchor } from "./useWorkToasts";

/** The open item's column; a flex column so the detail's aside shrinks to it and scrolls. */
export function WorkItemPanel({ children }: { readonly children: ReactNode }) {
  const toastAnchor = useRef<HTMLDivElement>(null);
  return (
    <div className="flex w-[min(32rem,45%)] min-h-0 shrink-0 flex-col border-l max-md:w-full max-md:border-l-0">
      <WorkToastAnchor value={toastAnchor}>{children}</WorkToastAnchor>
      <div ref={toastAnchor} aria-hidden className="h-0 shrink-0" />
    </div>
  );
}
