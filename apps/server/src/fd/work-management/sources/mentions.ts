import type { WorkPerson } from "@t3tools/contracts/fd/work-management";

export interface MentionSplit {
  readonly text: string;
  readonly person?: WorkPerson;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Splits `text` at each `@label` of `mentions`, longest label first so `@Ann Lee` wins over
 * `@Ann`. A mention needs no letter or digit right before its `@` or right after its label.
 */
export const splitMentions = (
  text: string,
  mentions: ReadonlyArray<WorkPerson>,
): ReadonlyArray<MentionSplit> => {
  const byLabel = new Map<string, WorkPerson>();
  for (const person of mentions) {
    if (person.label.length > 0 && !byLabel.has(person.label)) byLabel.set(person.label, person);
  }
  if (byLabel.size === 0 || !text.includes("@")) return [{ text }];
  const labels = [...byLabel.keys()].toSorted((a, b) => b.length - a.length).map(escapeRegExp);
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])@(${labels.join("|")})(?![\\p{L}\\p{N}_])`, "gu");
  const out: Array<MentionSplit> = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) out.push({ text: text.slice(last, match.index) });
    out.push({ text: match[0], person: byLabel.get(match[1]!)! });
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
};
