import type { FactoryListedRepository } from "./repositories.ts";
import type { FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";

import { ASK_OWNER } from "./author.ts";
import { fence, repairRepositoriesSections, repairRules } from "./repair.ts";
import { commandLine, describeResult } from "./review.ts";

/**
 * The repair turn an author gets when the server's verify run of its commit failed or timed out:
 * the command, how it ended and the end of its output.
 */
export const renderFixVerifyPrompt = (input: {
  readonly rulesOverride?: string | undefined;
  /** The failed run's receipt. */
  readonly receipt: FactoryVerifyReceipt;
  /** The end of the run's log. */
  readonly tail: string;
  /** Whether the log is longer than `tail`. */
  readonly tailCut?: boolean | undefined;
  readonly branch: string;
  /** This fix-verify round, from 1. */
  readonly round: number;
  /** A project of several repositories: each one, as the author's list names it. */
  readonly repositories?: ReadonlyArray<FactoryListedRepository> | undefined;
}): string => {
  const { receipt } = input;
  return [
    [
      `Factory verified commit ${receipt.headSha} on branch \`${input.branch}\` and the check failed: ${describeResult(receipt)} after ${Math.round(receipt.durationMs / 1000)} s.`,
      `Command: \`${commandLine(receipt)}\``,
    ].join("\n"),
    input.tail.trim().length === 0
      ? "The command printed nothing."
      : `The end of its output:\n${fence(input.tail, "text")}`,
    ...(input.tailCut === true
      ? [
          `This is only the end of a longer log, and the cause may come before it. Before you change code, read the whole log at \`${receipt.logPath}\`, or run the command again in the foreground if you cannot read that path.`,
        ]
      : []),
    "Your task: find why this check fails and fix it in this worktree, then stop.",
    ...repairRepositoriesSections(input.branch, input.repositories),
    ASK_OWNER,
    input.rulesOverride ??
      repairRules({
        branch: input.branch,
        round: input.round,
        verifyCommand: commandLine(receipt),
      }),
    "Reply with the cause you found, what you changed and the committed tests that cover it.",
  ].join("\n\n");
};
