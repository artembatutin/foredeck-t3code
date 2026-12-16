/**
 * What the author and reviewer turns of a delivery in a project of several repositories say about
 * them. Pure, like every prompt; a project of one repository renders none of it.
 */

/** A repository's path in the workspace, relative to its project folder; empty for that folder. */
const shownPath = (path: string) => (path === "" ? "`.` (the project folder)" : `\`${path}\``);

/**
 * The author's list: each repository by its path relative to the project folder, and how to work
 * across them. Every author turn of the delivery, first and repair alike, carries it.
 */
export const workspaceRepositoriesSection = (
  branch: string,
  paths: ReadonlyArray<string>,
): string =>
  [
    `This delivery spans ${paths.length} repositories, each a worktree in this workspace with branch \`${branch}\` already checked out. Their paths, relative to the project folder:`,
    ...paths.map((path) => `- ${shownPath(path)}`),
    "Commit in each repository you change, on the branch already checked out there, and switch no branch. Leave the repositories you do not need to change alone. Change no file outside them: those are links to the owner's own files, and no commit holds them.",
  ].join("\n");

/** One repository a review judges: its name in the workspace, worktree and commit range. */
export interface FactoryReviewedRepository {
  /** Its path relative to the project folder of the workspace, empty for that folder. */
  readonly name: string;
  /** Its worktree. */
  readonly path: string;
  /** The commit its branch began at. */
  readonly baseline: string;
  /** Its verified head. */
  readonly headSha: string;
}

/** Each repository the work changed, with its path, the commit it began at and its head. */
const changedList = (repositories: ReadonlyArray<FactoryReviewedRepository>) => {
  const changed = repositories.filter(({ baseline, headSha }) => baseline !== headSha);
  const unchanged = repositories.filter(({ baseline, headSha }) => baseline === headSha);
  return [
    ...changed.map(
      ({ name, path, baseline, headSha }) =>
        `- ${shownPath(name)} at \`${path}\`: began at ${baseline}, head ${headSha}, so its commits are \`${baseline}..${headSha}\``,
    ),
    ...(unchanged.length === 0
      ? []
      : [`Unchanged: ${unchanged.map(({ name }) => shownPath(name)).join(", ")}.`]),
  ];
};

/**
 * Read each with `git -C`; the review judges them together, the way they work with each other
 * included.
 */
const JUDGE_TOGETHER = [
  "Read each one's commits with `git -C <path> log <began>..<head>` and its changes with `git -C <path> diff <began>..<head>`.",
  "Judge the changes together, as one piece of work: each repository's change, and whether they fit each other, such as a call, contract, schema or version that one repository changes and another relies on.",
].join(" ");

/** The review's task for a workspace: the changed repositories, judged together. */
export const reviewWorkspaceTask = (
  branch: string,
  repositories: ReadonlyArray<FactoryReviewedRepository>,
): string =>
  [
    `Your task: review the work for this item on branch \`${branch}\` in this workspace, across the repositories it changed. Each is a worktree of the workspace, listed with its path, the commit it began at and its head:`,
    ...changedList(repositories),
    JUDGE_TOGETHER,
  ].join("\n");

/** A later round's task for a workspace: the repositories again, as the new commit has them. */
export const reviewWorkspaceAgainTask = (
  repositories: ReadonlyArray<FactoryReviewedRepository>,
): string =>
  [
    "Your task: review the work again, across the repositories it changed, and check what changed since the round you last reviewed. Each is a worktree of the workspace, listed with its path, the commit it began at and its head now:",
    ...changedList(repositories),
    JUDGE_TOGETHER,
  ].join("\n");
