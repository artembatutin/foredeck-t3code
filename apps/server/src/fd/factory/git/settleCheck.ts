import * as Effect from "effect/Effect";

import type { FactoryDeliveryState, FactorySettleResult } from "../pipeline/state.ts";
import { type FactoryBranchFacts, readBranchFacts, readSubmoduleWork } from "./branchFacts.ts";
import type { FactoryDeliveryCheckouts, FactoryWorkspaceCheckout } from "./deliveryWorkspace.ts";
import { evaluateSettle } from "./settle.ts";
import { readWorkspaceBranchFacts, repositoryLabel } from "./workspaceState.ts";

/** A branch that cannot be read never settles; the problem names only the path and operation. */
const unreadable = (problem: string): FactorySettleResult => ({
  status: "unrepairable",
  problems: [problem],
});

/**
 * Settles every repository of a workspace together, each against its own baseline, naming the
 * repository of each problem. One without a commit since its baseline is unchanged, which is fine
 * while another has one.
 */
const evaluateRepositoriesSettle = (
  repositories: ReadonlyArray<{ readonly name: string; readonly facts: FactoryBranchFacts }>,
  expectedBranch: string,
  alreadyDone = false,
): FactorySettleResult => {
  const problems: Array<string> = [];
  let unrepairable = false;
  for (const { name, facts } of repositories) {
    const evaluation = evaluateSettle(facts, expectedBranch, alreadyDone);
    if (evaluation.status === "settled") continue;
    for (const problem of evaluation.problems) {
      if (problem.rule === "no_new_commit") continue;
      if (problem.rule === "ai_identity" || problem.rule === "commit_after_done_report") {
        unrepairable = true;
      }
      problems.push(`In repository ${repositoryLabel(name)}: ${problem.description}`);
    }
  }
  if (!alreadyDone && repositories.every(({ facts }) => facts.commits.length === 0)) {
    problems.push("No commit was added since the baseline in any repository.");
  }
  if (problems.length === 0) return { status: "settled" };
  return { status: unrepairable ? "unrepairable" : "repairable", problems };
};

const readRepositoriesSettle = (
  state: FactoryDeliveryState,
  checkouts: ReadonlyArray<FactoryWorkspaceCheckout>,
) => {
  const unrecorded = checkouts.find(({ baseline }) => baseline === null);
  if (unrecorded !== undefined) {
    return Effect.succeed(
      unreadable(
        `The delivery has no recorded baseline for repository ${repositoryLabel(unrecorded.name)}.`,
      ),
    );
  }
  // A submodule counts only once it holds work of the delivery; until then it sits detached at
  // its pin, which its repository's own settle judges.
  return Effect.filter(checkouts, (checkout) =>
    checkout.submoduleOf === undefined
      ? Effect.succeed(true)
      : readSubmoduleWork({
          worktreePath: checkout.path,
          baselineSha: checkout.baseline ?? "",
          branch: state.branch,
        }),
  ).pipe(Effect.flatMap((judged) => readJudgedSettle(state, judged)));
};

const readJudgedSettle = (
  state: FactoryDeliveryState,
  checkouts: ReadonlyArray<FactoryWorkspaceCheckout>,
) =>
  readWorkspaceBranchFacts(
    checkouts.map(({ path, baseline }) => ({ path, baselineSha: baseline ?? "" })),
  ).pipe(
    Effect.map((read) =>
      evaluateRepositoriesSettle(
        checkouts.flatMap(({ name, path }) => {
          const facts = read.find((entry) => entry.path === path)?.facts;
          return facts === undefined ? [] : [{ name, facts }];
        }),
        state.branch,
        state.doneClaim !== undefined,
      ),
    ),
  );

/**
 * Reads the delivery's branch and evaluates the settle rules against it, for the settle check
 * after an author's turn and for a resume: in every repository of a workspace when the delivery
 * has several. A worktree that cannot be read is unrepairable.
 */
export const readSettle = (state: FactoryDeliveryState, checkoutsOf: FactoryDeliveryCheckouts) =>
  checkoutsOf(state).pipe(
    Effect.flatMap((checkouts) => {
      if (checkouts !== null) return readRepositoriesSettle(state, checkouts);
      const { worktreePath, baseline } = state;
      if (worktreePath === null || baseline === null) {
        return Effect.succeed(unreadable("The delivery has no recorded worktree and baseline."));
      }
      return readBranchFacts({ worktreePath, baselineSha: baseline }).pipe(
        Effect.map((facts): FactorySettleResult => {
          const evaluation = evaluateSettle(facts, state.branch, state.doneClaim !== undefined);
          return evaluation.status === "settled"
            ? evaluation
            : {
                status: evaluation.status,
                problems: evaluation.problems.map((problem) => problem.description),
              };
        }),
      );
    }),
    Effect.catchTags({
      FactoryWorktreeMissingError: (error) => Effect.succeed(unreadable(error.message)),
      FactoryBranchReadError: (error) => Effect.succeed(unreadable(error.message)),
    }),
  );
