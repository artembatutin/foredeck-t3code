import type { ReactNode } from "react";

/** The open item's column; a flex column so the detail's aside shrinks to it and scrolls. */
export function WorkItemPanel({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex w-[min(32rem,45%)] min-h-0 shrink-0 flex-col border-l max-md:w-full max-md:border-l-0">
      {children}
    </div>
  );
}
