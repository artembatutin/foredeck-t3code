import type { FactoryDeliveryStatus } from "@t3tools/contracts/fd/factory";

import { carriesAiAttribution, namesAiTool } from "../git/publishedText.ts";
import { needsYou } from "../snapshot.ts";
import type { FactoryBlock, FactoryDeliveryState } from "./state.ts";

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

const BLOCKED = "Factory is blocked on this item and needs you.";
const BLOCKED_ACTION = "Resume or cancel the delivery in Foredeck.";
const blockedBody = (reason: string | undefined) =>
  reason === undefined ? `${BLOCKED} ${BLOCKED_ACTION}` : `${BLOCKED} ${reason} ${BLOCKED_ACTION}`;

/**
 * The comment for moving from `before` to `after`: one for entering blocked, waiting, approved,
 * pr_open, cancelled or done from another status; none otherwise. A blocked comment keeps the reason's fixed text when it drops the facts. A child's
 * approval opens no pull request: its parent's carries it.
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
      const commit = after.receipts.at(-1)?.headSha;
      const { refresh } = before;
      if (refresh !== undefined) {
        const fixed = `Factory brought in ${refresh.branch}'s latest changes and verified again, and is updating the pull request.`;
        return {
          status: "approved",
          body: firstPublishable(
            [
              ...(commit === undefined
                ? []
                : [
                    `Factory brought in ${refresh.branch}'s latest changes and verified commit ${commit.slice(0, 7)} again, and is updating the pull request.`,
                  ]),
              fixed,
            ],
            "Factory brought in the base branch's latest changes and verified again, and is updating the pull request.",
          ),
        };
      }
      const next =
        after.kind === "child"
          ? ""
          : after.pullRequest === null
            ? ", and is opening its pull request"
            : ", and is updating its pull request";
      const fixed = `Factory approved this item after verify and review${next}.`;
      return {
        status: "approved",
        body:
          commit === undefined
            ? fixed
            : firstPublishable(
                [
                  `Factory approved commit ${commit.slice(0, 7)} for this item after verify and review${next}.`,
                ],
                fixed,
              ),
      };
    }
    case "pr_open": {
      const { pullRequest } = after;
      if (pullRequest === null) {
        return { status: "pr_open", body: "Factory opened a pull request for this item." };
      }
      // A follow-through round publishes to the pull request the delivery recorded before.
      const verb = before.pullRequest === null ? "opened" : "updated";
      const opened = (url: string) =>
        `Factory ${verb} pull request #${pullRequest.number}${url} for this item.`;
      return {
        status: "pr_open",
        body: firstPublishable([opened(` ${pullRequest.url}`)], opened("")),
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
      const { pullRequest } = after;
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
