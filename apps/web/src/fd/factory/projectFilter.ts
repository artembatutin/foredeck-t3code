import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { FactoryFinishedEnvironment } from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

/** The Factory route's search: the project chip chosen, or "all". */
export interface FactorySearch {
  /** `<environmentId>:<projectId>`, the scoped project key, or `all`. */
  readonly project?: string;
  /** `<sourceId>:<itemId>` of the item open beside the rows. */
  readonly item?: string;
  /** The scoped key of the open item's project, which no chip need have chosen. */
  readonly itemProject?: string;
}

export const FACTORY_ALL_PROJECTS = "all";

export function validateFactorySearch(raw: Record<string, unknown>): FactorySearch {
  const text = (value: unknown, max: number) =>
    typeof value === "string" && value.length > 0 ? value.slice(0, max) : undefined;
  const project = text(raw.project, 400);
  const item = text(raw.item, 300);
  const itemProject = text(raw.itemProject, 400);
  return {
    ...(project === undefined ? {} : { project }),
    ...(item === undefined || itemProject === undefined ? {} : { item, itemProject }),
  };
}

const STORAGE_KEY = "t3code:factory-project";

/** The chip chosen on the last visit; null where storage is unavailable. */
export function readRememberedFactoryProject(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function rememberFactoryProject(project: string) {
  try {
    window.localStorage.setItem(STORAGE_KEY, project);
  } catch {
    // The URL still carries the choice when storage is unavailable.
  }
}

interface InProject {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

const keyOf = ({ environmentId, projectId }: InProject) =>
  scopedProjectKey(scopeProjectRef(environmentId, projectId));

export interface FactoryProjectChip {
  readonly key: string;
  readonly title: string;
  /** Its deliveries not finished. */
  readonly active: number;
  /** Its deliveries whose next move is the owner's. */
  readonly needsYou: number;
}

/**
 * One chip per project with a delivery, a queued item or something finished in the window, by
 * title.
 */
export function factoryProjectChips({
  rows,
  upNext,
  finished,
  titles,
}: {
  rows: ReadonlyArray<InProject & { readonly presentation: { readonly yours: boolean } }>;
  upNext: ReadonlyArray<InProject & { readonly rows: ReadonlyArray<unknown> }>;
  finished: ReadonlyArray<FactoryFinishedEnvironment>;
  titles: ReadonlyMap<string, string>;
}): ReadonlyArray<FactoryProjectChip> {
  const chips = new Map<string, { title: string; active: number; needsYou: number }>();
  const touch = (project: InProject) => {
    const key = keyOf(project);
    const chip = chips.get(key) ?? {
      title: titles.get(key) ?? project.projectId,
      active: 0,
      needsYou: 0,
    };
    chips.set(key, chip);
    return chip;
  };
  for (const row of rows) {
    const chip = touch(row);
    chip.active += 1;
    if (row.presentation.yours) chip.needsYou += 1;
  }
  for (const list of upNext) if (list.rows.length > 0) touch(list);
  for (const { environmentId, deliveries } of finished) {
    for (const { projectId } of deliveries ?? []) touch({ environmentId, projectId });
  }
  return [...chips]
    .map(([key, chip]) => ({ key, ...chip }))
    .toSorted((left, right) => left.title.localeCompare(right.title));
}

/**
 * The project the screen is narrowed to, null for all: the one the link names, else the one
 * chosen last, while it has a chip. With a single project there is nothing to narrow.
 */
export function factoryChosenProject(
  chips: ReadonlyArray<FactoryProjectChip>,
  requested: string | undefined,
  remembered: string | null,
): string | null {
  if (chips.length < 2) return null;
  const choice = requested ?? remembered;
  return chips.some((chip) => chip.key === choice) ? choice : null;
}

/** Every section's content narrowed to one project; unchanged for all. */
export function narrowFactoryToProject<
  Row extends InProject,
  List extends InProject,
  Project extends { readonly environmentId: EnvironmentId; readonly id: ProjectId },
>(
  view: {
    rows: ReadonlyArray<Row>;
    upNext: ReadonlyArray<List>;
    finished: ReadonlyArray<FactoryFinishedEnvironment>;
    projects: ReadonlyArray<Project>;
  },
  project: string | null,
) {
  if (project === null) return view;
  return {
    rows: view.rows.filter((row) => keyOf(row) === project),
    upNext: view.upNext.filter((list) => keyOf(list) === project),
    // The environment's totals count every project, so the narrowed counts come from its rows.
    finished: view.finished.map(({ environmentId, deliveries }) => ({
      environmentId,
      deliveries:
        deliveries?.filter(
          (delivery) => keyOf({ environmentId, projectId: delivery.projectId }) === project,
        ) ?? null,
    })),
    projects: view.projects.filter(
      (entry) => keyOf({ environmentId: entry.environmentId, projectId: entry.id }) === project,
    ),
  };
}
