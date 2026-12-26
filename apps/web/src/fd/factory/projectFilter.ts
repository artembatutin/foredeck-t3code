import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { FactoryFinishedEnvironment } from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

/** The Factory route's search. */
export interface FactorySearch {
  /** `<environmentId>:<projectId>`, the scoped project key, or `all`. */
  readonly project?: string;
  /** What the rows are searched for. */
  readonly q?: string;
  /** `<sourceId>:<itemId>` of the item open beside the rows. */
  readonly item?: string;
  /** The scoped key of the open item's project, which need not be the chosen one. */
  readonly itemProject?: string;
}

export const FACTORY_ALL_PROJECTS = "all";

export function validateFactorySearch(raw: Record<string, unknown>): FactorySearch {
  const text = (value: unknown, max: number) =>
    typeof value === "string" && value.length > 0 ? value.slice(0, max) : undefined;
  const project = text(raw.project, 400);
  const q = text(raw.q, 200);
  const item = text(raw.item, 300);
  const itemProject = text(raw.itemProject, 400);
  return {
    ...(project === undefined ? {} : { project }),
    ...(q === undefined ? {} : { q }),
    ...(item === undefined || itemProject === undefined ? {} : { item, itemProject }),
  };
}

const STORAGE_KEY = "t3code:factory-project";

/** The project chosen on the last visit; null where storage is unavailable. */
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

export interface FactoryProjectChoice {
  readonly key: string;
  readonly title: string;
  /** Its deliveries whose next move is the owner's. */
  readonly needsYou: number;
}

/**
 * The projects to choose from: each with a delivery, a queued item or something finished in the window, by
 * title.
 */
export function factoryProjectChoices({
  rows,
  upNext,
  finished,
  titles,
}: {
  rows: ReadonlyArray<InProject & { readonly presentation: { readonly yours: boolean } }>;
  upNext: ReadonlyArray<InProject & { readonly rows: ReadonlyArray<unknown> }>;
  finished: ReadonlyArray<FactoryFinishedEnvironment>;
  titles: ReadonlyMap<string, string>;
}): ReadonlyArray<FactoryProjectChoice> {
  const choices = new Map<string, { title: string; needsYou: number }>();
  const touch = (project: InProject) => {
    const key = keyOf(project);
    const choice = choices.get(key) ?? {
      title: titles.get(key) ?? project.projectId,
      needsYou: 0,
    };
    choices.set(key, choice);
    return choice;
  };
  for (const row of rows) {
    const choice = touch(row);
    if (row.presentation.yours) choice.needsYou += 1;
  }
  for (const list of upNext) if (list.rows.length > 0) touch(list);
  for (const { environmentId, deliveries } of finished) {
    for (const { projectId } of deliveries ?? []) touch({ environmentId, projectId });
  }
  return [...choices]
    .map(([key, choice]) => ({ key, ...choice }))
    .toSorted((left, right) => left.title.localeCompare(right.title));
}

/**
 * The project the screen is narrowed to, null for all: the one the link names, else the one
 * chosen last, while it is offered. With a single project there is nothing to narrow.
 */
export function factoryChosenProject(
  choices: ReadonlyArray<FactoryProjectChoice>,
  requested: string | undefined,
  remembered: string | null,
): string | null {
  if (choices.length < 2) return null;
  const wanted = requested ?? remembered;
  return choices.some(({ key }) => key === wanted) ? wanted : null;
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

interface Searchable {
  readonly title?: string | undefined;
  readonly key?: string | undefined;
  readonly labels?: ReadonlyArray<string> | undefined;
}

/** Whether an item's title, key or labels hold every word typed; null while nothing is. */
export function factorySearchMatch(query: string): ((item: Searchable) => boolean) | null {
  const words = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
  if (words.length === 0) return null;
  return ({ title, key, labels = [] }) => {
    const text = [title, key, ...labels].join("\n").toLowerCase();
    return words.every((word) => text.includes(word));
  };
}
