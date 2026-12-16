import type { FactoryReviewDetails } from "@t3tools/contracts/fd/factory";

import type { FactoryAcceptedReview } from "./state.ts";

/** An author's reply is kept to this length on the review that repeats what it answered. */
export const AUTHOR_REPLY_MAX_LENGTH = 4_000;
const QUESTIONS_MAX = 10;
const REQUIREMENT_MAX_LENGTH = 300;
const REASON_MAX_LENGTH = 500;

const oneLine = (text: string, max: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/**
 * The author's reason about one item, as the author put it: the paragraphs of the reply that name
 * it, or the whole reply when none does (the fix-review turn asks it to answer by finding id).
 */
const reasonFor = (reply: string, mentions: RegExp) => {
  const paragraphs = reply.split(/\n\s*\n/).filter((paragraph) => mentions.test(paragraph));
  return oneLine(paragraphs.length === 0 ? reply : paragraphs.join(" "), REASON_MAX_LENGTH);
};

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
          (before.file === finding.file && before.line === finding.line),
      ),
    )
    .map((finding) => {
      const where = finding.line === null ? finding.file : `${finding.file}:${finding.line}`;
      return `Finding \`${finding.id}\` (${where}). The reviewer requires: ${oneLine(finding.detail, REQUIREMENT_MAX_LENGTH)} The author left it unchanged: ${reasonFor(authorReply, new RegExp(escaped(finding.id)))} Which stands?`;
    });
  const unmet = (details: FactoryReviewDetails) =>
    details.criteria.filter((criterion) => criterion.leftFor === undefined);
  const criteria = unmet(review.details)
    .filter(({ criterion }) => unmet(previous).some((before) => before.criterion === criterion))
    .map(({ criterion, detail }) => {
      const requirement = review.summary.criteria?.find(
        (stated) => stated.criterion === criterion,
      )?.requirement;
      return `Criterion ${criterion}${requirement === undefined ? "" : ` (${oneLine(requirement, REQUIREMENT_MAX_LENGTH)})`}. The reviewer requires: ${oneLine(detail, REQUIREMENT_MAX_LENGTH)} The author left it unchanged: ${reasonFor(authorReply, new RegExp(`criterion\\s*#?${criterion}\\b`, "i"))} Which stands?`;
    });
  return [...findings, ...criteria].slice(0, QUESTIONS_MAX);
};
