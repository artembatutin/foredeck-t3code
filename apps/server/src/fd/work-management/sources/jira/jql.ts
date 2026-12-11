import type {
  WorkListQuery,
  WorkListStatus,
  WorkNativeStatus,
} from "@t3tools/contracts/fd/work-management";

import { jiraCategoryFor } from "../../model/status.ts";

/** Jira project keys: an upper-case letter, then letters, digits or underscores. */
export const JIRA_PROJECT_KEY = /^[A-Z][A-Z0-9_]+$/;
/** Issue keys are case-insensitive on Jira; Work stores them upper-cased. */
export const JIRA_ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

export const normalizeIssueKey = (key: string) => key.trim().toUpperCase();

/** A JQL string literal: backslashes and double quotes escaped, line breaks flattened. */
export const jqlString = (value: string) =>
  `"${value
    .replace(/[\r\n]+/g, " ")
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')}"`;

/** Status category ids, which JQL accepts on every site whatever its language. */
const CATEGORY_IDS = { new: 2, done: 3, indeterminate: 4 } as const;

const categories = (statuses: ReadonlyArray<WorkNativeStatus>) => [
  ...new Set(statuses.map((status) => CATEGORY_IDS[jiraCategoryFor(status)])),
];

/**
 * The status category clause for a list's statuses. `unknown` is a category this build does not
 * know, which only an exclusion can name: the known categories nobody asked for are left out.
 */
const statusClause = (statuses: ReadonlyArray<WorkListStatus>): string | null => {
  const asked = categories(
    statuses.filter((status): status is WorkNativeStatus => status !== "unknown"),
  );
  if (!statuses.includes("unknown")) return `statusCategory in (${asked.join(", ")})`;
  const left = Object.values(CATEGORY_IDS).filter((id) => !asked.includes(id));
  return left.length === 0 ? null : `statusCategory not in (${left.join(", ")})`;
};

/** The project clause, narrowed to the source's label when it names one. */
const scopeClauses = (projectKey: string, label: string | undefined) => [
  `project = ${jqlString(projectKey)}`,
  ...(label === undefined || label.length === 0 ? [] : [`labels = ${jqlString(label)}`]),
];

/** The search for one page of a project's issues, newest first with a stable tie break. */
export const listJql = (projectKey: string, query: WorkListQuery, label?: string): string => {
  const clauses = scopeClauses(projectKey, label);
  const status =
    query.statuses === undefined || query.statuses.length === 0
      ? null
      : statusClause(query.statuses);
  if (status !== null) clauses.push(status);
  if (query.assignee === "me") clauses.push("assignee = currentUser()");
  if (query.assignedTo !== undefined) {
    clauses.push(
      query.assignedTo === null ? "assignee is EMPTY" : `assignee = ${jqlString(query.assignedTo)}`,
    );
  }
  if (query.types !== undefined && query.types.length > 0) {
    clauses.push(`issuetype in (${query.types.map(jqlString).join(", ")})`);
  }
  if (query.statusNames !== undefined && query.statusNames.length > 0) {
    clauses.push(`status in (${query.statusNames.map(jqlString).join(", ")})`);
  }
  if (query.fixVersions !== undefined && query.fixVersions.length > 0) {
    clauses.push(`fixVersion in (${query.fixVersions.map(jqlString).join(", ")})`);
  }
  if (query.labels !== undefined && query.labels.length > 0) {
    clauses.push(...query.labels.map((label) => `labels = ${jqlString(label)}`));
  }
  if (query.parent !== undefined)
    clauses.push(`parent = ${jqlString(normalizeIssueKey(query.parent))}`);
  const search = query.search?.trim();
  if (search !== undefined && search.length > 0) clauses.push(`text ~ ${jqlString(search)}`);
  return `${clauses.join(" AND ")} ORDER BY updated DESC, key DESC`;
};

/** An issue's children in its project, sub-tasks included, oldest first. */
export const childrenJql = (projectKey: string, parentKey: string, label?: string) =>
  `${[...scopeClauses(projectKey, label), `parent = ${jqlString(normalizeIssueKey(parentKey))}`].join(" AND ")} ORDER BY created ASC, key ASC`;

/** A search for specific issues, used to refresh linked items in one request. */
export const keysJql = (keys: ReadonlyArray<string>) =>
  `key in (${keys.map((key) => jqlString(normalizeIssueKey(key))).join(", ")})`;

/**
 * The search for a version's issues in the source's scope, by id since names can repeat, and
 * when asked only those in the done status category, as the list marks them.
 */
export const versionJql = (
  projectKey: string,
  versionId: string,
  label: string | undefined,
  done: boolean,
) =>
  [
    ...scopeClauses(projectKey, label),
    `fixVersion = ${versionId}`,
    ...(done ? [`statusCategory = ${CATEGORY_IDS.done}`] : []),
  ].join(" AND ");
