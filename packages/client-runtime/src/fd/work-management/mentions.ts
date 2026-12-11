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

/** The people chosen for a body that still mention them in it, each once. */
export const workMentionsIn = (
  body: string,
  people: ReadonlyArray<WorkPerson>,
): ReadonlyArray<WorkPerson> => {
  const seen = new Set<string>();
  return people.filter((person) => {
    if (seen.has(person.id) || !body.includes(`@${person.label}`)) return false;
    seen.add(person.id);
    return true;
  });
};
