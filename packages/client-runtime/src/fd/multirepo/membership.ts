import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { ProjectRepositoryInput, ProjectRepositoryInputs } from "@t3tools/contracts/project";
import { msg } from "gt-i18n";

/** The primary entry retains the existing working directory, including a subdirectory. */
export function repositoryDraft(
  project: Pick<OrchestrationProjectShell, "repositories" | "workspaceRoot" | "title">,
): ProjectRepositoryInputs {
  return project.repositories?.length
    ? project.repositories.map((repository) => ({ ...repository }))
    : [{ name: project.title, rootPath: project.workspaceRoot }];
}

/** A saved checkout and the primary one keep their path; only a new, unsaved row takes a path. */
export function repositoryPathEditable(
  repository: Pick<ProjectRepositoryInput, "id">,
  index: number,
) {
  return index > 0 && repository.id === undefined;
}

export const repositoryMembershipHelp = msg(
  "Add existing Git checkouts on this environment. New conversations use this list; existing conversations keep their saved repositories. Removing an entry keeps its files. Multiple repositories share their checkouts and disable worktrees and whole-turn undo.",
);

export function validRepositoryDraft(repositories: ProjectRepositoryInputs) {
  return (
    repositories.length > 0 &&
    repositories.length <= 16 &&
    repositories.every(
      (repository) => repository.name.trim().length > 0 && repository.rootPath.trim().length > 0,
    )
  );
}
