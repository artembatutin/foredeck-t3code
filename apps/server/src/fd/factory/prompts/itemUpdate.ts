import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type WorkItemDetail, workItemScopeChanged } from "@t3tools/contracts/fd/work-management";

import { type FactoryAuthorItem, itemSections } from "./author.ts";

/** The item as a Factory turn reads it, with the links that say what each thread started from. */
export type FactoryCurrentItem = FactoryAuthorItem &
  Pick<WorkItemDetail, "links" | "scopeFingerprint">;

/**
 * A Factory turn for a thread that started before its item's title or description changed, led by
 * the item as it now reads; any other turn unchanged. Work's rule decides what a change is, so a
 * progress note, comment or status move never counts as one.
 */
export const withCurrentItem = (
  prompt: string,
  item: FactoryCurrentItem,
  threadId: ThreadId,
): string => {
  const link = item.links.find((candidate) => candidate.threadId === threadId);
  if (link === undefined || !workItemScopeChanged(link, item)) return prompt;
  return [
    ...itemSections(item, `Work item ${item.key} changed after this thread started: ${item.title}`),
    "This is the item's current description. It replaces the one you were given earlier: judge every criterion as the item now reads, not as it read when this thread started.",
    prompt,
  ].join("\n\n");
};
