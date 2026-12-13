import { useProjects } from "../../state/entities";
import { useReadableWorkEnvironments } from "./state";

/** The projects Work can read and offers, by title: readable environments, no scratch projects. */
export function useWorkProjects() {
  const readableEnvironments = useReadableWorkEnvironments();
  return useProjects()
    .filter((project) => readableEnvironments.includes(project.environmentId) && !project.isScratch)
    .toSorted((left, right) => left.title.localeCompare(right.title));
}
