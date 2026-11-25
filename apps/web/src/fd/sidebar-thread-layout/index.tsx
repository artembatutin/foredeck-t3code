import type { ReactNode } from "react";

/** Every fd thread card is two lines: project and branch, then the title. */
export const THREAD_CARD_HEIGHT = 60;

/** A row's hover action: icon-only, with its own tint on hover so it reads as a button. */
export const THREAD_ROW_ACTION_CLASS_NAME =
  "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md bg-transparent text-muted-foreground transition-colors hover:bg-sidebar-foreground/8 hover:text-foreground data-popup-open:bg-sidebar-foreground/8 data-popup-open:text-foreground";

export function ThreadCardContent({ children }: { children: ReactNode }) {
  return (
    <div className="relative z-10 h-15 px-(--sidebar-row-content-inset) py-(--sidebar-content-inset)">
      {children}
    </div>
  );
}
