// oxlint-disable-next-line effecttsgo/node-builtin-import -- a synchronous hash keeps this a pure function.
import * as NodeCrypto from "node:crypto";

import {
  type WorkComment,
  WorkItemId,
  type WorkItemSummary,
  type WorkPriority,
  type WorkSourceConfig,
  type WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import type { CodeQualityBacklogIssue } from "../../../code-quality/index.ts";
import {
  BODY_MAX_CHARS,
  COMMENT_MAX_CHARS,
  COMMENTS_MAX,
  truncateText,
} from "../../model/bounds.ts";
import { workItemContentFingerprint } from "../../model/scope.ts";
import { fromCodeQualityStates } from "../../model/status.ts";
import type { WorkSourceItemDetail } from "../WorkSourceAdapter.ts";

export type CodeQualityConfig = Extract<WorkSourceConfig, { readonly kind: "code-quality" }>;

/** Issues a detail lists by line before it only counts the rest. */
const BODY_ISSUES_MAX = 50;

/**
 * One Work item: every issue of one rule in one file. A rule that fires hundreds of times is
 * then as many items as files it fires in, never hundreds per file.
 */
export interface IssueGroup {
  readonly itemId: WorkItemId;
  readonly ruleKey: string;
  readonly ruleName: string;
  readonly path: string;
  readonly issues: ReadonlyArray<CodeQualityBacklogIssue>;
}

export interface Browse {
  readonly base: string;
  readonly projectKey: string;
}

/** Stable for a rule and file, and within what an item id may hold; the store maps it back. */
export const groupItemId = (ruleKey: string, path: string): WorkItemId =>
  WorkItemId.make(
    `cq-${NodeCrypto.createHash("sha256").update(`${ruleKey}\0${path}`).digest("hex").slice(0, 24)}`,
  );

const escaped = (text: string) => text.replace(/[.+^${}()|[\]\\?]/g, "\\$&");

/**
 * Whether a file is inside the filter: a glob when it has a `*` (`**` crosses directories, `*`
 * stays in one), else that directory or file itself.
 */
export const matchesPath = (filter: string | undefined, path: string): boolean => {
  const wanted = (filter ?? "").trim().replace(/^\.?\/+/, "");
  if (wanted.length === 0) return true;
  if (!wanted.includes("*")) {
    const directory = wanted.replace(/\/+$/, "");
    return path === directory || path.startsWith(`${directory}/`);
  }
  const pattern = wanted
    .split(/(\*\*\/|\*\*|\*)/)
    .map((part) =>
      part === "**/" ? "(?:.*/)?" : part === "**" ? ".*" : part === "*" ? "[^/]*" : escaped(part),
    )
    .join("");
  return new RegExp(`^${pattern}$`).test(path);
};

/** Groups by rule and file, in the order each group's first issue was read. No file, no item. */
export const groupIssues = (
  issues: ReadonlyArray<CodeQualityBacklogIssue>,
  pathFilter?: string,
): ReadonlyArray<IssueGroup> => {
  const groups = new Map<string, { -readonly [K in keyof IssueGroup]: IssueGroup[K] }>();
  for (const issue of issues) {
    if (issue.path === null || !matchesPath(pathFilter, issue.path)) continue;
    const itemId = groupItemId(issue.ruleKey, issue.path);
    const group = groups.get(itemId);
    if (group === undefined) {
      groups.set(itemId, {
        itemId,
        ruleKey: issue.ruleKey,
        ruleName: issue.ruleName,
        path: issue.path,
        issues: [issue],
      });
    } else {
      group.issues = [...group.issues, issue];
    }
  }
  return [...groups.values()];
};

const SEVERITY_PRIORITY: Readonly<Record<string, WorkPriority>> = {
  BLOCKER: "high",
  HIGH: "high",
  CRITICAL: "high",
  MEDIUM: "medium",
  MAJOR: "medium",
  LOW: "low",
  MINOR: "low",
  INFO: "low",
};
const PRIORITY_ORDER: ReadonlyArray<WorkPriority> = ["high", "medium", "low"];

const priorityOf = (issues: ReadonlyArray<CodeQualityBacklogIssue>): WorkPriority | null => {
  const found = new Set(
    issues.flatMap((issue) =>
      issue.severities.flatMap((severity) => SEVERITY_PRIORITY[severity.toUpperCase()] ?? []),
    ),
  );
  return PRIORITY_ORDER.find((priority) => found.has(priority)) ?? null;
};

const timestamp = (value: string | null): string | null =>
  value === null
    ? null
    : Option.match(DateTime.make(value), { onNone: () => null, onSome: DateTime.formatIso });

const singleLine = (text: string) => text.replace(/\s+/g, " ").trim();

const issuesUrl = (browse: Browse, ruleKey: string, path: string): string => {
  const query = new URLSearchParams({ id: browse.projectKey, rules: ruleKey, files: path });
  return `${browse.base}/project/issues?${query.toString()}`;
};

/**
 * The item for a rule in a file. `issues` may be empty: an item SonarQube reports no issue for
 * any more is done.
 */
export const toSummary = (
  sourceId: WorkSourceId,
  group: Omit<IssueGroup, "itemId">,
  browse: Browse,
): WorkItemSummary => {
  const file = group.path.slice(group.path.lastIndexOf("/") + 1);
  const title = singleLine(`${group.ruleName} in ${group.path}`);
  const updated = group.issues
    .flatMap((issue) => timestamp(issue.updatedAt) ?? [])
    .toSorted()
    .at(-1);
  const open = group.issues.filter((issue) => issue.status === "open");
  return {
    ref: { sourceId, itemId: groupItemId(group.ruleKey, group.path) },
    kind: "code-quality",
    key: `${group.ruleKey} ${file}`,
    title: title.length === 0 ? group.ruleKey : title.slice(0, 512),
    status: fromCodeQualityStates(group.issues.map((issue) => issue.status)),
    nativeStatus: null,
    blocked: false,
    priority: priorityOf(open.length > 0 ? open : group.issues),
    labels: [
      ...new Set(
        group.issues.flatMap((issue) => issue.softwareQualities.map((q) => q.toLowerCase())),
      ),
    ].slice(0, 8),
    assignee: null,
    parent: null,
    blockedBy: [],
    url: browse.base.startsWith("http") ? issuesUrl(browse, group.ruleKey, group.path) : null,
    updatedAt: updated ?? null,
    // Only what a write can change: each issue and how SonarQube leaves it.
    revision: NodeCrypto.createHash("sha256")
      .update(
        group.issues
          .map((issue) => `${issue.key}:${issue.status}`)
          .toSorted()
          .join("\n"),
      )
      .digest("hex")
      .slice(0, 16),
    invalid: null,
  };
};

const STATE_NAMES = {
  open: "open",
  accepted: "accepted",
  false_positive: "false positive",
  fixed: "fixed",
} as const;

export const toComment = (comment: CodeQualityBacklogIssue["comments"][number]): WorkComment => ({
  id: comment.id,
  author: comment.author === null ? null : { id: comment.author, label: comment.author },
  body: truncateText(comment.text, COMMENT_MAX_CHARS).text,
  createdAt: timestamp(comment.createdAt) ?? "1970-01-01T00:00:00.000Z",
  updatedAt: null,
});

/**
 * The item with what an agent needs to fix it: where each issue is, what SonarQube says of it,
 * and the rule's guidance. Messages and guidance are SonarQube's and the analysed code's words.
 */
export const toDetail = (input: {
  readonly sourceId: WorkSourceId;
  readonly group: Omit<IssueGroup, "itemId">;
  readonly browse: Browse;
  readonly guidance: string | null;
}): WorkSourceItemDetail => {
  const { group } = input;
  const summary = toSummary(input.sourceId, group, input.browse);
  const open = group.issues.filter((issue) => issue.status === "open");
  const listed = (open.length > 0 ? open : group.issues)
    .toSorted((a, b) => (a.line ?? 0) - (b.line ?? 0))
    .slice(0, BODY_ISSUES_MAX);
  const rest = group.issues.length - listed.length;
  const body = [
    `SonarQube rule \`${group.ruleKey}\`: ${group.ruleName}`,
    `File: \`${group.path}\``,
    group.issues.length === 0
      ? "SonarQube reports no issue here any more."
      : `${open.length} open of ${group.issues.length} ${group.issues.length === 1 ? "issue" : "issues"}.`,
    ...(listed.length === 0
      ? []
      : [
          "",
          "Issues, as SonarQube reports them:",
          ...listed.map(
            (issue) =>
              `- ${issue.line === null ? "file" : `line ${issue.line}`}: ${issue.message} (${STATE_NAMES[issue.status]})`,
          ),
          ...(rest > 0 ? [`- and ${rest} more`] : []),
        ]),
    ...(input.guidance === null || input.guidance.length === 0
      ? []
      : ["", "Rule guidance:", input.guidance]),
    "",
    "An issue closes when an analysis of the main branch no longer finds it.",
  ].join("\n");
  const bounded = truncateText(body, BODY_MAX_CHARS);
  const comments = group.issues
    .flatMap((issue) => issue.comments)
    .map(toComment)
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  const shown = comments.slice(-COMMENTS_MAX);
  return {
    ...summary,
    body: bounded.text,
    bodyTruncated: bounded.truncated,
    bodyFidelity: "exact",
    // What the item asks is its rule and file: issues come and go without changing that.
    scopeFingerprint: workItemContentFingerprint({
      kind: "code-quality",
      title: summary.title,
      body: `${group.ruleKey}\n${group.path}`,
      bodyTruncated: false,
      bodyFidelity: "exact",
    }),
    comments: shown,
    commentsTruncated: comments.length > shown.length,
    children: [],
    blocking: [],
    transitions: [],
  };
};

/** The filter a config names, as its source's identity among a project's backlogs. */
export const backlogIdentity = (config: CodeQualityConfig): string => {
  const list = (values: ReadonlyArray<string>) => [...new Set(values)].toSorted().join(",");
  const parts = [
    ["severity", list(config.severities)],
    ["quality", list(config.softwareQualities)],
    ["rule", list(config.ruleKeys)],
    ["path", (config.pathFilter ?? "").trim()],
  ].flatMap(([name, value]) => (value === "" ? [] : [`${name}=${value}`]));
  return `sonarqube:${parts.length === 0 ? "all" : parts.join(";")}`;
};
