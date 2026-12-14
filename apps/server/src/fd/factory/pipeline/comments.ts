import type { FactoryDeliveryStatus } from "@t3tools/contracts/fd/factory";

import { carriesAiAttribution, namesAiTool } from "../git/publishedText.ts";
import { needsYou } from "../snapshot.ts";
import { type FactoryBlock, type FactoryDeliveryState, leftCriteria } from "./state.ts";

/**
 * The Work comment a delivery's transition posts on its item, so a tracker shows what Factory
 * needs from the owner, or that the work is ready, without Foredeck open. Pure: the worker posts
 * what this returns once the step that made the transition is stored.
 */

/**
 * The statuses whose entry is announced: blocked and waiting need the owner; the others report.
 * Cancelled is announced however it came, so each item's last Factory comment says how its
 * delivery ended: a parent's cancel cancels its children, each on its own item. Done is the merge,
 * closed out.
 */
export type FactoryCommentedStatus = Extract<
  FactoryDeliveryStatus,
  "blocked" | "waiting" | "approved" | "pr_open" | "cancelled" | "done"
>;

export interface FactoryTransitionComment {
  readonly status: FactoryCommentedStatus;
  readonly body: string;
}

/** A mention, which would notify someone on GitHub or Jira under the owner's credentials. */
const MENTION = /(?<![\w@])@[A-Za-z0-9]/;

const publishable = (text: string) =>
  !namesAiTool(text) && !carriesAiAttribution(text) && !MENTION.test(text);

/**
 * The first of the texts that names no AI agent, model or provider, carries no attribution and
 * mentions no one, else `fixed`, which never does. Each text drops more of the facts that can
 * bring those in: a quoted commit subject or branch, a review problem, an error tag, a repository
 * name in a URL.
 */
const firstPublishable = (texts: ReadonlyArray<string>, fixed: string) =>
  texts.find(publishable) ?? fixed;

/**
 * The block with none of the free text its problems, failure detail or planner's note quote, so
 * its message is the reason's fixed text alone. The other reasons' facts are roles, statuses,
 * stages and counts.
 */
const withoutFreeText = (block: FactoryBlock): FactoryBlock => {
  switch (block.reason) {
    case "unsettled":
    case "invalid_submission":
    case "allowance_exhausted":
      return { ...block, problems: [] };
    case "owner_decision":
      return { ...block, questions: [] };
    case "effect_failed":
    case "reviewed_refused":
      return { ...block, detail: "Factory could not complete a step." };
    case "plan_empty":
      return { ...block, note: null };
    case "follow_through_exhausted":
      return { ...block, report: null };
    case "merge_conflict":
      return { ...block, files: [] };
    default:
      return block;
  }
};

const listed = (label: string, values: ReadonlyArray<string>) =>
  values.length === 0 ? [] : [`${label}: ${values.join(", ")}.`];

/**
 * The item was already done, so no pull request carries the work: the comment says where it is,
 * as the author reported and the review accepted it.
 */
const alreadyDone = (
  after: FactoryDeliveryState,
  { report }: NonNullable<FactoryDeliveryState["doneClaim"]>,
): FactoryTransitionComment => {
  const commit = after.receipts.at(-1)?.headSha;
  const closing = `Verify and review passed${commit === undefined ? "" : ` on commit ${commit.slice(0, 7)}`}, so Factory opened no pull request and is done with it.`;
  const where = [
    ...listed("Commits", report.commits),
    ...listed("Files", report.files),
    ...listed("Tests", report.tests),
  ];
  const lead = "Factory found the work for this item already done on its base branch.";
  return {
    status: "done",
    body: firstPublishable(
      [
        [lead, report.summary.trim(), ...where, closing].filter((part) => part !== "").join(" "),
        [lead, ...where, closing].join(" "),
      ],
      `${lead} ${closing}`,
    ),
  };
};

/**
 * The criteria review left for the owner, with the reviewer's evidence, as a sentence after an
 * approval; empty when it left none. They never blocked the delivery.
 */
const leftForOwner = (after: FactoryDeliveryState) => {
  const left = leftCriteria(after).filter(({ leftFor }) => leftFor === "owner");
  if (left.length === 0) return "";
  const sentence = (text: string) => text.trim().replace(/[\s.;]+$/, "");
  const entries = left.map(
    ({ criterion, requirement, evidence }) =>
      `criterion ${criterion}${requirement === undefined ? "" : ` (${sentence(requirement)})`}: ${sentence(evidence)}`,
  );
  return ` Left for you to check: ${entries.join("; ")}.`;
};

/** `body` with what review left for the owner, when that can be published; `body` alone if not. */
const withLeftForOwner = (body: string, after: FactoryDeliveryState) => {
  const left = leftForOwner(after);
  return left === "" ? [body] : [`${body}${left}`, body];
};

const BLOCKED = "Factory is blocked on this item and needs you.";
const BLOCKED_ACTION = "Resume or cancel the delivery in Foredeck.";
const blockedBody = (reason: string | undefined) =>
  reason === undefined ? `${BLOCKED} ${BLOCKED_ACTION}` : `${BLOCKED} ${reason} ${BLOCKED_ACTION}`;

/**
 * The comment for moving from `before` to `after`: one for entering a commented status from another,
 * except approved for a delivery that is not a child, whose pull request comment carries it. A
 * blocked comment keeps the reason's fixed text when it drops the facts.
 */
export const transitionComment = (
  before: FactoryDeliveryState,
  after: FactoryDeliveryState,
): FactoryTransitionComment | undefined => {
  if (after.status === before.status) return undefined;
  switch (after.status) {
    case "blocked": {
      const { block } = after;
      return {
        status: "blocked",
        body: firstPublishable(
          [
            blockedBody(needsYou(after)),
            ...(block === null
              ? []
              : [blockedBody(needsYou({ ...after, block: withoutFreeText(block) }))]),
          ],
          blockedBody(undefined),
        ),
      };
    }
    case "waiting":
      return {
        status: "waiting",
        body: "Factory is waiting for your decision on this item in Foredeck.",
      };
    case "approved": {
      // Only a child announces its approval: any other delivery opens or updates its pull
      // request next, and that comment carries the approval.
      if (after.kind !== "child") return undefined;
      const commit = after.receipts.at(-1)?.headSha;
      const fixed = "Factory approved this item after verify and review.";
      return {
        status: "approved",
        body: firstPublishable(
          [
            ...(commit === undefined
              ? []
              : withLeftForOwner(
                  `Factory approved commit ${commit.slice(0, 7)} for this item after verify and review.`,
                  after,
                )),
            ...withLeftForOwner(fixed, after),
          ],
          fixed,
        ),
      };
    }
    case "pr_open": {
      const { pullRequest } = after;
      const commit = after.receipts.at(-1)?.headSha;
      const approved =
        commit === undefined
          ? "Factory approved this item after verify and review"
          : `Factory approved commit ${commit.slice(0, 7)} for this item after verify and review`;
      if (pullRequest === null) {
        const opened = `${approved} and opened a pull request.`;
        return {
          status: "pr_open",
          body: firstPublishable(withLeftForOwner(opened, after), opened),
        };
      }
      // A follow-through round publishes to the pull request the delivery recorded before.
      const verb = before.pullRequest === null ? "opened" : "updated";
      const published = (url: string) =>
        `${approved} and ${verb} pull request #${pullRequest.number}${url}.`;
      return {
        status: "pr_open",
        body: firstPublishable(
          [
            ...withLeftForOwner(published(` ${pullRequest.url}`), after),
            ...withLeftForOwner(published(""), after),
          ],
          published(""),
        ),
      };
    }
    case "cancelled": {
      const { pullRequest } = after;
      if (pullRequest?.outcome !== "closed") {
        return { status: "cancelled", body: "The delivery was cancelled." };
      }
      const closed = (url: string) =>
        `Pull request #${pullRequest.number}${url} for this item was closed without merging, so Factory cancelled the delivery; its branch and commits stay, and its worktree is removed once its commits are on the remote and nothing is working in it.`;
      return {
        status: "cancelled",
        body: firstPublishable([closed(` ${pullRequest.url}`)], closed("")),
      };
    }
    case "done": {
      const { pullRequest, doneClaim } = after;
      if (pullRequest === null && doneClaim !== undefined) return alreadyDone(after, doneClaim);
      // A child's work merged with its parent's pull request.
      if (pullRequest === null) {
        return {
          status: "done",
          body: "The work for this item was merged, and Factory is done with it.",
        };
      }
      const merged = (url: string) =>
        `Pull request #${pullRequest.number}${url} for this item was merged, and Factory is done with it.`;
      return {
        status: "done",
        body: firstPublishable([merged(` ${pullRequest.url}`)], merged("")),
      };
    }
    default:
      return undefined;
  }
};
