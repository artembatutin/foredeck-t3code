import { type ComponentProps, type ReactNode, useRef } from "react";

import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { cn } from "../../lib/utils";
import { useKeptScroll } from "../kept-place";
import { FdPageControls, FdPageHeader } from "../page-header";

/**
 * The Work page's header and controls over its items. The header and controls take the whole
 * width in both layouts, so switching between list and board moves no control; the list keeps
 * its readable column under them while the board takes the width and the height.
 */
export function WorkPageFrame({
  board,
  keptAs,
  controls,
  children,
  ...header
}: Omit<ComponentProps<typeof FdPageHeader>, "wide"> & {
  readonly board: boolean;
  /** Names what the page lists, so coming back to it lands where it was scrolled. */
  readonly keptAs?: string | undefined;
  readonly controls: ReactNode;
  readonly children: ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useKeptScroll(scrollRef, keptAs);
  return (
    <>
      <FdPageHeader {...header} wide />
      <div
        ref={scrollRef}
        className={cn(
          "scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto",
          board && "flex flex-col",
        )}
      >
        <WorkspacePageContainer
          width="expanded"
          className={cn("max-w-none gap-4", board && "min-h-0 flex-1 pb-3")}
        >
          {controls === null ? null : <FdPageControls>{controls}</FdPageControls>}
          {/* The expanded container's content width, which the list's rows keep. */}
          <div className={board ? "contents" : "mx-auto flex w-full max-w-[69rem] flex-col gap-4"}>
            {children}
          </div>
        </WorkspacePageContainer>
      </div>
    </>
  );
}
