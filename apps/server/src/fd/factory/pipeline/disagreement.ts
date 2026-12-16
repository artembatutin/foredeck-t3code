import type { FactoryReviewDetails } from "@t3tools/contracts/fd/factory";

import type { FactoryAcceptedReview } from "./state.ts";

/** The repository a finding names, and its file and line, as the turns that list it say it. */
export const findingLocation = (finding: {
  readonly repository?: string | undefined;
  readonly file: string;
  readonly line: number | null;
}): string => {
  const at = finding.line === null ? finding.file : `${finding.file}:${finding.line}`;
  if (finding.repository === undefined) return at;
  return finding.repository === ""
    ? `${at} in the project folder`
    : `${at} in repository ${finding.repository}`;
};

/** An author's reply is kept to this length on the review that repeats what it answered. */
export const AUTHOR_REPLY_MAX_LENGTH = 4_000;
/**
 * The length a client shows of each `owner_decision` question; a disagreement question is built
 * to fit it whole, so the owner reads both sides.
 */
export const OWNER_QUESTION_MAX_LENGTH = 300;
const QUESTIONS_MAX = 10;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const cut = (line: string, max: number) =>
  line.length <= max ? line : max <= 1 ? "…" : `${line.slice(0, max - 1)}…`;

/**
 * The author's reason about one item, as the author put it: the paragraphs of the reply that name
 * it, or the whole reply when none does (the fix-review turn asks it to answer by finding id).
 */
const reasonFor = (reply: string, mentions: RegExp) => {
  const paragraphs = reply.split(/\n\s*\n/).filter((paragraph) => mentions.test(paragraph));
  return oneLine(paragraphs.length === 0 ? reply : paragraphs.join(" "));
};

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * One question within `OWNER_QUESTION_MAX_LENGTH`: what it is about, then the reviewer's
 * requirement and the author's reason sharing the room left, the author's at least half of it.
 */
const question = (subject: string, requirement: string, reason: string) => {
  const parts = {
    requires: " The reviewer requires: ",
    reason: " The author left it unchanged: ",
    end: " Which stands?",
  };
  const fixed = parts.requires.length + parts.reason.length + parts.end.length;
  const head = cut(subject, Math.floor((OWNER_QUESTION_MAX_LENGTH - fixed) / 3));
  const room = OWNER_QUESTION_MAX_LENGTH - fixed - head.length;
  const requirementRoom = Math.min(requirement.length, Math.floor(room / 2));
  const said = cut(requirement, requirementRoom);
  return `${head}${parts.requires}${said}${parts.reason}${cut(reason, room - said.length)}${parts.end}`;
};

/**
 * The owner's questions when a review blocks again, on an unchanged commit, on what the review the
 * author answered blocked on: one per repeated blocking finding and unmet criterion, each with what
 * the reviewer requires and the author's reason for leaving it, from its reply. Empty when the
 * review repeats none of them.
 */
export const disagreementQuestions = (
  previous: FactoryReviewDetails,
  review: Pick<FactoryAcceptedReview, "summary"> & { readonly details: FactoryReviewDetails },
  authorReply: string,
): ReadonlyArray<string> => {
  const blockingFindings = (details: FactoryReviewDetails) =>
    details.findings.filter((finding) => finding.required || finding.blocking);
  const earlier = blockingFindings(previous);
  const findings = blockingFindings(review.details)
    .filter((finding) =>
      earlier.some(
        (before) =>
          before.id === finding.id ||
          (before.repository === finding.repository &&
            before.file === finding.file &&
            before.line === finding.line),
      ),
    )
    .map((finding) => {
      const where = findingLocation(finding);
      return question(
        `Finding \`${finding.id}\` (${where}).`,
        oneLine(finding.detail),
        reasonFor(authorReply, new RegExp(escaped(finding.id))),
      );
    });
  const unmet = (details: FactoryReviewDetails) =>
    details.criteria.filter((criterion) => criterion.leftFor === undefined);
  const criteria = unmet(review.details)
    .filter(({ criterion }) => unmet(previous).some((before) => before.criterion === criterion))
    .map(({ criterion, detail }) => {
      const requirement = review.summary.criteria?.find(
        (stated) => stated.criterion === criterion,
      )?.requirement;
      return question(
        `Criterion ${criterion}${requirement === undefined ? "" : ` (${oneLine(requirement)})`}.`,
        oneLine(detail),
        reasonFor(authorReply, new RegExp(`criterion\\s*#?${criterion}\\b`, "i")),
      );
    });
  return [...findings, ...criteria].slice(0, QUESTIONS_MAX);
};
