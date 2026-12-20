import { normalizeSearchText } from "~/lib/utils";

export function threadLinkMatcher(query: string, locale?: string) {
  const localQuery = query.trim().toLocaleLowerCase(locale);
  const foldedQuery = normalizeSearchText(query);
  return (text: string) =>
    text.toLocaleLowerCase(locale).includes(localQuery) ||
    normalizeSearchText(text).includes(foldedQuery);
}

export type ThreadLinkEmptyState = "searching" | "failed" | "none";

export function threadLinkEmptyState(
  rowCount: number,
  isPending: boolean,
  failed: boolean,
): ThreadLinkEmptyState | null {
  if (rowCount > 0) return null;
  if (isPending) return "searching";
  return failed ? "failed" : "none";
}
