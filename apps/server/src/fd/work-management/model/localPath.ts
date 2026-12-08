import { truncateText } from "./bounds.ts";

const LOCAL_PATH_QUOTE_MAX_CHARS = 120;

/** Ends a path in prose, backticks or a Markdown link target. */
const PATH_END = /[\s`()[\]<>"']/;

const TRAILING_PUNCTUATION = /[.,;:!?]/;

const normalize = (path: string) => path.replaceAll("\\", "/");
const trimSlashes = (path: string) => path.replace(/\/+$/, "");

/** A match counts only where the root starts a path, not mid-way through a URL or longer path. */
const startsPath = (text: string, index: number) =>
  index === 0 || PATH_END.test(text[index - 1]!) || text.slice(0, index).endsWith("file://");

const isEnd = (text: string, index: number) => index === text.length || PATH_END.test(text[index]!);

/** The root ends at a slash, the end of the path, or sentence punctuation that closes it. */
const endsRoot = (text: string, index: number) => {
  if (text[index] === "/" || isEnd(text, index)) return true;
  let next = index;
  while (next < text.length && TRAILING_PUNCTUATION.test(text[next]!)) next += 1;
  return next > index && isEnd(text, next);
};

/**
 * The first absolute path in `text` under one of `roots`, cut to LOCAL_PATH_QUOTE_MAX_CHARS,
 * or undefined. Either slash style matches, and a sibling folder that only shares a root's
 * prefix does not.
 */
export const findLocalPath = (
  text: string,
  roots: ReadonlyArray<string | null | undefined>,
): string | undefined => {
  const haystack = normalize(text);
  let first: { readonly start: number; readonly rootEnd: number } | undefined;
  for (const root of roots) {
    if (root === null || root === undefined) continue;
    const needle = trimSlashes(normalize(root.trim()));
    // A filesystem root would match every absolute path.
    if (needle.length === 0 || /^[A-Za-z]:$/.test(needle)) continue;
    for (
      let index = haystack.indexOf(needle);
      index !== -1 && (first === undefined || index < first.start);
      index = haystack.indexOf(needle, index + 1)
    ) {
      const rootEnd = index + needle.length;
      if (startsPath(haystack, index) && endsRoot(haystack, rootEnd)) {
        first = { start: index, rootEnd };
        break;
      }
    }
  }
  if (first === undefined) return undefined;
  let end = first.rootEnd;
  while (end < text.length && !PATH_END.test(text[end]!)) end += 1;
  const path = text.slice(first.start, end).replace(/[.,;:!?]+$/, "");
  return truncateText(path, LOCAL_PATH_QUOTE_MAX_CHARS).text;
};

export const localPathMessage = (path: string) =>
  `This text names a path on this machine: ${path}. Write paths relative to the repository root, and drop links to local files.`;
