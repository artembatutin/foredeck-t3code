import {
  CHECKS_IN_FOREGROUND,
  COMMIT_BEFORE_ENDING,
  DEPENDENT_TESTS,
  verifyRule,
} from "./author.ts";
import type { FactoryRepositoryBaseConflict } from "../git/baseConflict.ts";

/** What a conflict round must keep to, whether it merges one base or a workspace's. */
const conflictRules = (input: {
  readonly branch: string;
  readonly verifyCommand: string | null;
}) => [
  "Keep the intent of both sides: what this branch's task changes, and what the base changed since the branch started. Never drop either side's change to make the merge go through.",
  "Change only what resolving the conflicts and keeping the merged code working needs.",
  input.verifyCommand === null
    ? "Run focused checks on the merged code. The server verifies the commit again after your turn."
    : verifyRule(input.verifyCommand),
  DEPENDENT_TESTS,
  CHECKS_IN_FOREGROUND,
  COMMIT_BEFORE_ENDING,
  `Commit the merge on \`${input.branch}\` with a Conventional Commits subject (\`type(scope): summary\`), not Git's default merge message, and leave the worktree clean: nothing staged, modified or untracked.`,
  "Never push, switch branches, rebase, edit outside this worktree or rewrite existing commits: Factory verifies, reviews and pushes the branch after your turn, then merges the pull request.",
  "Never name an AI agent, model or provider in commits, and add no AI attribution (Generated-by, Assisted-by, generated with, AI co-authors).",
  "Stop and say so when you need credentials you do not have or a decision only the owner can make.",
];

/**
 * The conflict round an author gets when its pull request cannot merge because the branch
 * conflicts with its base: merge the base tip Factory fetched, resolve, verify and commit.
 */
export const renderConflictPrompt = (input: {
  readonly branch: string;
  readonly baseBranch: string;
  /** The base tip Factory fetched into this worktree. */
  readonly baseSha: string;
  /** The paths a merge of `baseSha` leaves conflicted, as Factory read them. */
  readonly files: ReadonlyArray<string>;
  /** The delivery's verify command as one line; null when the project has none. */
  readonly verifyCommand: string | null;
}): string => {
  const rules = conflictRules(input);
  return [
    `The pull request of branch \`${input.branch}\` cannot merge: it conflicts with its base branch \`${input.baseBranch}\`.`,
    input.files.length === 0
      ? "Factory could not tell which files conflict."
      : `Merging the base leaves these files conflicted:\n${input.files.map((file) => `- \`${file}\``).join("\n")}`,
    `Your task: merge commit \`${input.baseSha}\` (the tip of \`${input.baseBranch}\`, already fetched into this worktree) into \`${input.branch}\` with \`git merge --no-ff --no-commit ${input.baseSha}\`, resolve every conflict, then commit the merge. Merge that commit, not a newer fetch of the base: Factory judges the branch's own commits from it.`,
    `Rules:\n${rules.map((rule) => `- ${rule}`).join("\n")}`,
    "Reply with the files you resolved, how you kept both sides' intent in each, and what checks you ran.",
  ].join("\n\n");
};

/**
 * A workspace's conflict round: in each listed repository, merge the base tip Factory fetched
 * there and resolve the files listed under it, then verify the workspace and commit each merge.
 */
export const renderWorkspaceConflictPrompt = (input: {
  readonly branch: string;
  /** Each repository's base to merge, with the paths a merge of it leaves conflicted. */
  readonly repositories: ReadonlyArray<FactoryRepositoryBaseConflict>;
  /** The delivery's verify command as one line; null when the project has none. */
  readonly verifyCommand: string | null;
}): string => {
  const sections = input.repositories.map(({ repository, branch, sha, files }) =>
    [
      `${repository === "" ? "The project folder" : `Repository \`${repository}\``}: merge commit \`${sha}\`, the tip of its base branch \`${branch}\`, already fetched there.`,
      files.length === 0
        ? "Factory could not tell which files conflict."
        : `Merging it leaves these files conflicted:\n${files.map((file) => `- \`${file}\``).join("\n")}`,
    ].join("\n"),
  );
  return [
    `The pull requests of branch \`${input.branch}\` cannot merge: in the repositories below it conflicts with its base branch.`,
    sections.join("\n\n"),
    `Your task: in each repository listed, from its folder, merge its commit into \`${input.branch}\` with \`git merge --no-ff --no-commit <commit>\`, resolve every conflict, then commit the merge. Merge those commits, not a newer fetch of a base: Factory judges the branch's own commits from them.`,
    `Rules:\n${conflictRules(input)
      .map((rule) => `- ${rule}`)
      .join("\n")}`,
    "Reply with the files you resolved in each repository, how you kept both sides' intent in each, and what checks you ran.",
  ].join("\n\n");
};
