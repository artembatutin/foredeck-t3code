import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";

import { FactoryThreadGroupToggle, useFactoryAuthorRow } from "~/fd/factory";
import { ThreadWorkBadge, useThreadWorkLinked } from "~/fd/work-management";

/** A row's hover action: icon-only, with its own tint on hover so it reads as a button. */
export const THREAD_ROW_ACTION_CLASS_NAME =
  "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md bg-transparent text-muted-foreground transition-colors hover:bg-sidebar-foreground/8 hover:text-foreground data-popup-open:bg-sidebar-foreground/8 data-popup-open:text-foreground";

/**
 * A linked thread's Work key chip and its delivery's disclosure, for the row's meta line so the
 * title keeps its line. Null on a thread with neither, so the line still folds without them.
 */
export function useThreadRowWorkMeta(environmentId: EnvironmentId, threadId: ThreadId): ReactNode {
  const linked = useThreadWorkLinked(environmentId, threadId);
  const authorRow = useFactoryAuthorRow(environmentId, threadId);
  if (!linked && !authorRow) return null;
  return (
    <>
      <ThreadWorkBadge environmentId={environmentId} threadId={threadId} />
      <FactoryThreadGroupToggle environmentId={environmentId} threadId={threadId} />
    </>
  );
}
