/**
 * What the author and reviewer turns of a delivery in a project of several repositories say about
 * them. Pure, like every prompt; a project of one repository renders none of it.
 */

/** A repository by its name in the workspace; empty for the project folder. */
const shownPath = (path: string) => (path === "" ? "`.` (the project folder)" : `\`${path}\``);

/** One repository on the author's list: its name in the workspace and where it is from the project folder. */
export interface FactoryListedRepository {
  /** As the review and its findings name it (see `workspaceRepositoryName`); empty for the project folder. */
  readonly name: string;
  /** Its path from the project folder, `/`-separated, such as `../shared` beside it. */
  readonly path: string;
  /** A submodule's: the name of the repository that pins it. */
  readonly submoduleOf?: string;
}

/** How a submodule is marked where a repository is listed. */
const submoduleNote = (submoduleOf: string | undefined) =>
  submoduleOf === undefined ? "" : `, a submodule of ${shownPath(submoduleOf)}`;

/** How to change a submodule: its own commit on the branch, then its new pin. */
const SUBMODULE_RULE = (branch: string) =>
  `A submodule checked out in a repository is a repository of its own, which Git leaves on no branch at the commit its repository pins. To change one, check out branch \`${branch}\` inside it with \`git switch -c ${branch}\` and commit there, then commit its new pin in the repository that holds it, with \`git add <its path>\`. Leave a submodule you do not change at its pin.`;

/**
 * The author's list: each repository by its name, with its path from the project folder where
 * that differs, and how to work across them. Every author turn, first and repair alike, carries it.
 */
export const workspaceRepositoriesSection = (
  branch: string,
  repositories: ReadonlyArray<FactoryListedRepository>,
): string =>
  [
    `This delivery spans ${repositories.length} repositories, each a worktree in this workspace with branch \`${branch}\` already checked out. Each by its name, with its path from the project folder where that differs:`,
    ...repositories.map(({ name, path, submoduleOf }) =>
      path === name
        ? `- ${shownPath(name)}${submoduleNote(submoduleOf)}`
        : `- ${shownPath(name)} at \`${path}\`${submoduleNote(submoduleOf)}`,
    ),
    "Commit in each repository you change, on the branch already checked out there, and switch no branch. Leave the repositories you do not need to change alone. Change no file outside them: those are links to the owner's own files, and no commit holds them.",
    SUBMODULE_RULE(branch),
  ].join("\n");

/** One repository a review judges: its name in the workspace, worktree and commit range. */
export interface FactoryReviewedRepository {
  /** Its name in the workspace (see `workspaceRepositoryName`), empty for the project folder. */
  readonly name: string;
  /** Its worktree. */
  readonly path: string;
  /** The commit its branch began at. */
  readonly baseline: string;
  /** Its verified head. */
  readonly headSha: string;
  /** A submodule's: the name of the repository that pins it. */
  readonly submoduleOf?: string;
}

/** Each repository the work changed, with its path, the commit it began at and its head. */
const changedList = (repositories: ReadonlyArray<FactoryReviewedRepository>) => {
  const changed = repositories.filter(({ baseline, headSha }) => baseline !== headSha);
  const unchanged = repositories.filter(({ baseline, headSha }) => baseline === headSha);
  return [
    ...changed.map(
      ({ name, path, baseline, headSha, submoduleOf }) =>
        `- ${shownPath(name)}${submoduleNote(submoduleOf)} at \`${path}\`: began at ${baseline}, head ${headSha}, so its commits are \`${baseline}..${headSha}\``,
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
