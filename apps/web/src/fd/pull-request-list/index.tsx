import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { type Msg, useGT, useMessages } from "gt-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import {
  CHECKS_OPTIONS,
  DRAFT_OPTIONS,
  pullRequestProjectKey,
  REVIEW_OPTIONS,
} from "../../components/pullRequest/PullRequestListFilters";
import { INVOLVEMENT_TABS, STATE_TABS } from "../../components/pullRequest/pullRequestListOptions";
import type {
  PullRequestListPreferencePatch,
  PullRequestListPreferences,
} from "../../components/pullRequest/pullRequestListPreferences";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { type FdFilterChip, FdFilterChips } from "../list-filters";
import { FD_TONE_MARK, FdListSection, type FdTone } from "../list-rows";
import { FdNeedsYouCount, FdProjectMenu } from "../project-menu";
import { isNeedsYou, type PullRequestAttentionGroup, type PullRequestReason } from "./attention";

/** Every filter off; the project is where the list looks, not a filter, and stays. */
const UNFILTERED: PullRequestListPreferencePatch = {
  q: undefined,
  state: "open",
  involvement: "all",
  author: undefined,
  labels: undefined,
  draft: undefined,
  review: undefined,
  checks: undefined,
  host: undefined,
};

const hasFilters = (search: PullRequestListPreferences) =>
  Boolean(
    search.state !== "open" ||
    search.involvement !== "all" ||
    search.author ||
    search.labels?.length ||
    search.draft ||
    search.review ||
    search.checks ||
    search.host ||
    (search.environmentId && !search.projectId),
  );

/** Whether the typed search is all that narrows the list. */
export const pullRequestSearchOnly = (search: PullRequestListPreferences) =>
  Boolean(search.q?.trim()) && !hasFilters(search);

/** What clears the pull request list's filters; null while it has none. */
export const clearPullRequestFilters = (
  search: PullRequestListPreferences,
  onChange: (patch: PullRequestListPreferencePatch) => void,
): (() => void) | null =>
  hasFilters(search) || search.q?.trim()
    ? () =>
        onChange({
          ...UNFILTERED,
          // With a project chosen, its server only says where that project is.
          environmentId: search.projectId === undefined ? undefined : search.environmentId,
        })
    : null;

/**
 * The pull request list's filters from its link, as Work shows its own. A qualifier typed in the
 * search, such as "label:bug", stays in the search.
 */
export function PullRequestFilterChips({
  search,
  hosts,
  servers,
  clears,
  onChange,
}: {
  search: PullRequestListPreferences;
  hosts: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  servers: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  /** False while an empty result offers Clear filters itself. */
  clears: boolean;
  onChange: (patch: PullRequestListPreferencePatch) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const named = (
    options: ReadonlyArray<{ readonly value: string; readonly label: string | Msg }>,
    value: string,
  ) => {
    const option = options.find((each) => each.value === value);
    return option === undefined ? value : resolve(option.label);
  };
  const chips: ReadonlyArray<FdFilterChip> = [
    ...(search.state === "open"
      ? []
      : [
          {
            key: "state",
            text: gt`State: ${{ value: named(STATE_TABS, search.state) }}`,
            onRemove: () => onChange({ state: "open" }),
          },
        ]),
    ...(search.involvement === "all"
      ? []
      : [
          {
            key: "involvement",
            text: gt`Involvement: ${{ value: named(INVOLVEMENT_TABS, search.involvement) }}`,
            onRemove: () => onChange({ involvement: "all" }),
          },
        ]),
    ...(search.author === undefined
      ? []
      : [
          {
            key: "author",
            text: gt`Author: ${{ value: search.author }}`,
            onRemove: () => onChange({ author: undefined }),
          },
        ]),
    ...(search.labels ?? []).map((label) => ({
      key: `label:${label}`,
      text: gt`Label: ${{ value: label }}`,
      onRemove: () => {
        const rest = (search.labels ?? []).filter((each) => each !== label);
        onChange({ labels: rest.length === 0 ? undefined : rest });
      },
    })),
    ...(search.draft === undefined
      ? []
      : [
          {
            key: "draft",
            text: named(DRAFT_OPTIONS, search.draft),
            onRemove: () => onChange({ draft: undefined }),
          },
        ]),
    ...(search.review === undefined
      ? []
      : [
          {
            key: "review",
            text: gt`Review: ${{ value: named(REVIEW_OPTIONS, search.review) }}`,
            onRemove: () => onChange({ review: undefined }),
          },
        ]),
    ...(search.checks === undefined
      ? []
      : [
          {
            key: "checks",
            text: gt`Checks: ${{ value: named(CHECKS_OPTIONS, search.checks) }}`,
            onRemove: () => onChange({ checks: undefined }),
          },
        ]),
    ...(search.host === undefined
      ? []
      : [
          {
            key: "host",
            text: gt`Host: ${{ value: named(hosts, search.host) }}`,
            onRemove: () => onChange({ host: undefined }),
          },
        ]),
    // A server chosen by its project stands for that project, which is no filter.
    ...(search.environmentId === undefined || search.projectId !== undefined
      ? []
      : [
          {
            key: "server",
            text: gt`Server: ${{ value: named(servers, search.environmentId) }}`,
            onRemove: () => onChange({ environmentId: undefined }),
          },
        ]),
  ];
  return (
    <FdFilterChips
      chips={chips}
      onClear={clears ? clearPullRequestFilters(search, onChange) : null}
    />
  );
}

/**
 * The project the list shows. Each project's count is of the rows that need the viewer, so it is
 * known only while every project is listed.
 */
export function PullRequestProjectMenu<
  Project extends {
    readonly id: ProjectId;
    readonly environmentId: EnvironmentId;
    readonly title: string;
  },
>({
  projects,
  chosen,
  groups,
  unavailable,
  onChoose,
}: {
  projects: ReadonlyArray<Project>;
  chosen: { readonly id: ProjectId; readonly environmentId: EnvironmentId } | null;
  groups: ReadonlyArray<
    PullRequestAttentionGroup<{
      readonly projectId: ProjectId;
      readonly environmentId: EnvironmentId;
    }>
  >;
  /** Why a project's host could not be read, by project key. */
  unavailable: ReadonlyMap<string, string>;
  onChoose: (project: Project | undefined) => void;
}) {
  const needsYou = new Map<string, number>();
  if (chosen === null) {
    for (const { projectId, environmentId } of groups.find(isNeedsYou)?.entries ?? []) {
      const key = pullRequestProjectKey({ id: projectId, environmentId });
      needsYou.set(key, (needsYou.get(key) ?? 0) + 1);
    }
  }
  return (
    <FdProjectMenu
      projects={projects.map((project) => {
        const key = pullRequestProjectKey(project);
        return {
          key,
          title: project.title,
          needsYou: <FdNeedsYouCount count={needsYou.get(key) ?? 0} />,
          unavailable: unavailable.get(key),
        };
      })}
      chosen={chosen === null ? null : pullRequestProjectKey(chosen)}
      onChoose={(key) =>
        onChoose(projects.find((project) => pullRequestProjectKey(project) === key))
      }
    />
  );
}

/** The width the list and an open item need side by side, as on Work and Factory. */
const SIDE_BY_SIDE_REM = 52;

/**
 * Whether the page is too narrow to show the list beside an open pull request, which then covers
 * it, and the ref of the element holding both.
 */
export function usePullRequestCoversList() {
  const area = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the page's DOM width, which the sidebar and the window change
  useLayoutEffect(() => {
    const element = area.current;
    if (element === null) return;
    const measure = () =>
      setNarrow(
        element.clientWidth <
          SIDE_BY_SIDE_REM * parseFloat(getComputedStyle(document.documentElement).fontSize),
      );
    measure();
    return observeResize(element, measure);
  }, []);
  return { area, narrow };
}

const REASON_TONE = {
  "review-requested": "attention",
  "changes-requested": "attention",
  "checks-failing": "danger",
  conflicts: "danger",
  ready: "attention",
} as const satisfies Record<PullRequestReason, FdTone>;

/** Why the row needs the viewer, first on its second line, as Work and Factory say it. */
export function PullRequestReasonText({
  reason,
  base,
}: {
  reason: PullRequestReason;
  base: string;
}) {
  const gt = useGT();
  return (
    <span className={cn("shrink-0 font-medium", FD_TONE_MARK[REASON_TONE[reason]].text)}>
      {reason === "review-requested"
        ? gt`Review requested`
        : reason === "changes-requested"
          ? gt`Changes requested`
          : reason === "checks-failing"
            ? gt`Checks failing`
            : reason === "conflicts"
              ? gt`Conflicts with ${{ branch: base }}`
              : gt`Ready to merge`}
    </span>
  );
}

/** A group of the list under the heading Work and Factory use, folding as theirs do. */
export function PullRequestListSection({
  group,
  count,
  children,
}: {
  group: { readonly key: string; readonly label: string };
  count: number;
  children: ReactNode;
}) {
  const resolve = useMessages();
  if (!group.label) return <div className="divide-y divide-border/60">{children}</div>;
  return (
    <FdListSection
      label={resolve(group.label)}
      count={count}
      defaultOpen
      keptAs={`pull-requests-fold|${group.key}`}
    >
      <div className="divide-y divide-border/60">{children}</div>
    </FdListSection>
  );
}

export {
  type PullRequestAttentionGroup,
  type PullRequestReason,
  pullRequestRepositoryLabels,
  pullRequestsByAttention,
} from "./attention";
