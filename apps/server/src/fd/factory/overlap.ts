/** How many paths one item's text may name before the rest are ignored. */
const NAMED_PATHS_MAX = 100;

const normalized = (raw: string): string | undefined => {
  let path = raw.trim();
  // A link's anchor or query, and a `file.ts:42` or `file.ts:40-60` location, name the file.
  path = path.replace(/[#?].*$/u, "").replace(/:\d+(?:-\d+)?$/u, "");
  path = path.replace(/^(?:\.\/)+/u, "").replace(/\/+$/u, "");
  if (path.length === 0 || /\s/u.test(path) || path.startsWith("/") || path.includes("\\")) {
    return undefined;
  }
  if (/^[a-z][a-z0-9+.-]*:/iu.test(path)) return undefined;
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return undefined;
  }
  return path;
};

/**
 * The repository-relative paths an item's text may name: each code span and each Markdown link
 * target, without anchors or line numbers. Whether one exists is left to the caller.
 */
export const namedPathCandidates = (text: string): ReadonlyArray<string> => {
  const found = new Set<string>();
  const spans = [
    ...text.matchAll(/`([^`\n]+)`/gu),
    ...text.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/gu),
  ];
  for (const match of spans) {
    const path = normalized(match[1] ?? "");
    if (path !== undefined) found.add(path);
    if (found.size === NAMED_PATHS_MAX) break;
  }
  return [...found];
};

/** Whether a path of `left` is a path of `right`, or a directory holding one, or the other way. */
export const pathsOverlap = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean =>
  left.some((a) => right.some((b) => a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`)));

/**
 * `items` with those whose paths overlap `busy` moved after the rest, each part keeping its order.
 * An item that names no path overlaps nothing.
 */
export const orderAvoidingOverlap = <Item>(
  items: ReadonlyArray<{ readonly item: Item; readonly paths: ReadonlyArray<string> }>,
  busy: ReadonlyArray<string>,
): { readonly order: ReadonlyArray<Item>; readonly overlapping: ReadonlyArray<Item> } => {
  const clear: Array<Item> = [];
  const overlapping: Array<Item> = [];
  for (const { item, paths } of items) {
    (pathsOverlap(paths, busy) ? overlapping : clear).push(item);
  }
  return { order: [...clear, ...overlapping], overlapping };
};
