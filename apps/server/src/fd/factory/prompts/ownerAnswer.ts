import type { FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";

import type { FactoryOwnerAnswer } from "../pipeline/state.ts";
import { fence } from "./repair.ts";
import { reviewInstructionSections, verifiedCommitSection } from "./review.ts";

const ANSWER_MAX_CHARS = 8_000;

const RESUMED_WITHOUT_COMMENT =
  "The owner resumed the delivery without a comment on the item. Its description may have changed.";

/** The owner's answer, bounded; empty when they resumed the delivery without a comment. */
const answerText = ({ answer }: FactoryOwnerAnswer): string => {
  const text = answer?.trim() ?? "";
  return text.length > ANSWER_MAX_CHARS
    ? `${text.slice(0, ANSWER_MAX_CHARS)}\n[answer truncated]`
    : text;
};

const questionsSection = ({ questions }: FactoryOwnerAnswer): string =>
  `Factory asked the owner:\n${questions.map((question) => `- ${question}`).join("\n")}`;

/** The questions the owner was asked and what they answered in comments on the item. */
const answerSections = (answer: FactoryOwnerAnswer, text: string): ReadonlyArray<string> => [
  questionsSection(answer),
  `The owner's answer, from their comments on the item:\n${fence(text, "text")}`,
];

/**
 * The turn that gives the owner's answer to the thread that asked for it. The author goes on with
 * its task; a reviewer judges the verified commit again, as review round `round`.
 */
export const renderOwnerAnswerPrompt = (
  input: { readonly answer: FactoryOwnerAnswer; readonly rulesOverride?: string | undefined } & (
    | { readonly role: "author" }
    | {
        readonly role: "reviewer";
        readonly round: number;
        readonly receipt: FactoryVerifyReceipt;
      }
  ),
): string => {
  const text = answerText(input.answer);
  if (input.role === "author") {
    return (
      text.length === 0
        ? [
            `${RESUMED_WITHOUT_COMMENT} Read the item again, and go on with your task from where you stopped where the item now settles the question.`,
            questionsSection(input.answer),
            "Where the item still leaves a question open, call `factory_ask_owner` again with what is left open, and end your turn. Otherwise commit your work before you end your turn, as your task's rules say.",
          ]
        : [
            "The owner answered your questions. Go on with your task from where you stopped, as their answer decides it.",
            ...answerSections(input.answer, text),
            "If the answer still leaves you unable to go on, call `factory_ask_owner` again with what is left open, and end your turn. Otherwise commit your work before you end your turn, as your task's rules say.",
          ]
    ).join("\n\n");
  }
  const judgement =
    text.length === 0
      ? [
          `Factory review round ${input.round}. Your last review waited on the owner. ${RESUMED_WITHOUT_COMMENT}`,
          questionsSection(input.answer),
          "Your task: judge the same commit again against the item as it now reads. A criterion the owner moved out of the item, or settled in it in a way this commit meets, is no longer unmet. Keep `owner_decision` only on what is still the owner's to decide or supply.",
        ]
      : [
          `Factory review round ${input.round}. Your last review waited on the owner, and the owner answered.`,
          ...answerSections(input.answer, text),
          "Your task: judge the same commit again in the light of the answer. Judge each criterion as the item and the answer now put it: a criterion the owner moved out of the item, or settled in a way this commit meets, is no longer unmet. Keep `owner_decision` only on what is still the owner's to decide or supply.",
        ];
  return [
    ...judgement,
    verifiedCommitSection(input.receipt),
    ...reviewInstructionSections(undefined, input.rulesOverride),
  ].join("\n\n");
};

/**
 * Any other author or reviewer turn while the owner's answer stands, led by that answer, so the
 * work after an owner decision follows it.
 */
export const withOwnerAnswer = (text: string, answer: FactoryOwnerAnswer | undefined): string => {
  if (answer === undefined) return text;
  const answered = answerText(answer);
  return (
    answered.length === 0
      ? [
          `This delivery waited on its owner. ${RESUMED_WITHOUT_COMMENT} Read the item again: where it now settles a question, it applies to this turn.`,
          questionsSection(answer),
          text,
        ]
      : [
          "This delivery waited on its owner, who has answered. Their decision applies to this turn.",
          ...answerSections(answer, answered),
          text,
        ]
  ).join("\n\n");
};
