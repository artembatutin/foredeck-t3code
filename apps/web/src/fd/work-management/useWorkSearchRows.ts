import {
  workListsUnread,
  workLocalSearch,
  type WorkSourcePages,
} from "@t3tools/client-runtime/fd/work-management";
import { useState } from "react";

/**
 * The rows a list draws. While the read for a new search is out, the rows last read for the same
 * list (`scope`, everything but the search) are narrowed to it locally rather than dropped for a
 * skeleton; the server's answer replaces them once it arrives.
 */
export function useWorkSearchRows<
  List extends { readonly sourceId: string; readonly pages: WorkSourcePages },
>(scope: string, term: string | undefined, lists: ReadonlyArray<List>): ReadonlyArray<List> {
  const [kept, setKept] = useState<{
    readonly scope: string;
    readonly mark: string;
    readonly lists: ReadonlyArray<List>;
  } | null>(null);
  if (workListsUnread(lists)) {
    return kept !== null && kept.scope === scope ? workLocalSearch(kept.lists, term) : lists;
  }
  if (lists.length > 0) {
    // Adjusted during render and set only when what was read changes, so it settles.
    const mark = `${term ?? ""}|${lists
      .map(({ sourceId, pages }) => `${sourceId}:${pages.updatedAt}:${pages.items.length}`)
      .join(",")}`;
    if (kept === null || kept.scope !== scope || kept.mark !== mark) {
      setKept({ scope, mark, lists });
    }
  }
  return lists;
}
