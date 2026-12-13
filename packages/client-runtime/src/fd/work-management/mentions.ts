import type { WorkPerson } from "@t3tools/contracts/fd/work-management";

const QUERY_MAX_CHARS = 40;

/**
 * The `@` being typed at `caret`: where it starts and what follows it so far. An `@` counts only at
 * the start of a line or after a space or bracket, so an email address never opens the picker.
 */
export const workMentionQuery = (
  text: string,
  caret: number,
): { readonly start: number; readonly query: string } | null => {
  const before = text.slice(0, caret);
  const start = before.lastIndexOf("@");
  if (start === -1 || (start > 0 && !/[\s([{]/.test(before[start - 1]!))) return null;
  const query = before.slice(start + 1);
  if (query.length > QUERY_MAX_CHARS || /^\s|\n/.test(query)) return null;
  return { start, query };
};

/** The text with the `@query` from `start` to `caret` replaced by the person's mention. */
export const workInsertMention = (
  text: string,
  start: number,
  caret: number,
  person: WorkPerson,
): { readonly text: string; readonly caret: number } => {
  // A space follows unless the text already goes on with one or with punctuation.
  const mention = `@${person.label}${/^[\s.,;:!?)\]}]/.test(text.slice(caret)) ? "" : " "}`;
  return {
    text: `${text.slice(0, start)}${mention}${text.slice(caret)}`,
    caret: start + mention.length,
  };
};

/** What a Jira read puts a backslash before (`escapeText` in the server's Jira ADF reader). */
const JIRA_ESCAPED = /[\\`*_~[\]<]/;
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A pattern for the label as typed or as a Jira read escapes it. */
const labelPattern = (label: string) =>
  Array.from(label, (char) => (JIRA_ESCAPED.test(char) ? "\\\\?" : "") + escapeRegExp(char)).join(
    "",
  );
const unescapeJira = (value: string) => value.replace(/\\([\\`*_~[\]<])/g, "$1");

/**
 * The people chosen for a body that still mention them in it, each once. A mention inside a quote,
 * such as a reply's quote of another comment, notifies no one.
 */
export const workMentionsIn = (
  body: string,
  people: ReadonlyArray<WorkPerson>,
): ReadonlyArray<WorkPerson> => {
  const own = body
    .split(/\r?\n/)
    .filter((line) => !/^\s*>/.test(line))
    .join("\n");
  const seen = new Set<string>();
  return people.filter((person) => {
    if (seen.has(person.id) || !new RegExp(`@${labelPattern(person.label)}`, "u").test(own)) {
      return false;
    }
    seen.add(person.id);
    return true;
  });
};

/** The people a search offers, those whose name starts with `query` first, each tier as given. */
export const workPeopleRanked = <P extends WorkPerson>(
  people: ReadonlyArray<P>,
  query: string,
): ReadonlyArray<P> => {
  const typed = query.trim().toLowerCase();
  if (typed.length === 0) return people;
  const starts = (person: P) => person.label.toLowerCase().startsWith(typed);
  return [...people.filter(starts), ...people.filter((person) => !starts(person))];
};

const escapeMarkdown = (value: string) => value.replace(/[\\`*_{}[\]()#+\-.!<>|~]/g, "\\$&");
/** A fenced block or an inline code span, where a mention stays as typed. */
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;

/**
 * The Markdown with each `@label` of `mentions` outside code made a link to `href(index)`, index
 * into `mentions`, so the renderer can show it as a mention. A mention needs no letter or digit
 * right before its `@` or right after its label; the longest label wins.
 */
export const workMentionMarkdown = (
  text: string,
  mentions: ReadonlyArray<WorkPerson>,
  href: (index: number) => string,
): string => {
  const indexByLabel = new Map<string, number>();
  mentions.forEach((person, index) => {
    if (person.label.length > 0 && !indexByLabel.has(person.label)) {
      indexByLabel.set(person.label, index);
    }
  });
  if (indexByLabel.size === 0 || !text.includes("@")) return text;
  const labels = [...indexByLabel.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])@(${labels.map(labelPattern).join("|")})(?!\\\\?[\\p{L}\\p{N}_])`,
    "gu",
  );
  const link = (prose: string) =>
    prose.replace(pattern, (whole, matched: string) => {
      const label = indexByLabel.has(matched) ? matched : unescapeJira(matched);
      const index = indexByLabel.get(label);
      return index === undefined ? whole : `[@${escapeMarkdown(label)}](${href(index)})`;
    });
  let out = "";
  let last = 0;
  for (const code of text.matchAll(CODE)) {
    out += link(text.slice(last, code.index)) + code[0];
    last = code.index + code[0].length;
  }
  return out + link(text.slice(last));
};
