import type { PullRequestInvolvement, PullRequestListEntry } from "@t3tools/contracts/pullRequest";
import { msg } from "gt-react";

import { comparePullRequestsByRecency } from "@t3tools/client-runtime/pull-request-list-merge";
import {
  type PullRequestGroup,
  pullRequestEntryViewer,
  type PullRequestViewers,
} from "../../components/pullRequest/pullRequestList.logic";
import type { PullRequestListSort } from "../../components/pullRequest/pullRequestListPreferences";

/** Why a pull request waits on the viewer. */
export type PullRequestReason =
  | "review-requested"
  | "changes-requested"
  | "checks-failing"
  | "conflicts"
  | "ready";

export interface PullRequestAttentionGroup<Entry> {
  readonly key: string;
  readonly label: string;
  readonly entries: ReadonlyArray<Entry>;
}

const NEEDS_YOU = "needsYou";
const LABELS = {
  [NEEDS_YOU]: msg("Needs you"),
  waiting: msg("Waiting on others"),
  others: msg("Others"),
} as const;

export const isNeedsYou = ({ key }: { readonly key: string }) => key === NEEDS_YOU;

type Entry = PullRequestListEntry & { readonly environmentId?: string };
type Role = "author" | "reviewer" | null;

/**
 * What an open pull request needs from the viewer, the most blocking first; null while it is
 * someone else's move. A draft asks for nothing yet.
 */
export function pullRequestReason(
  entry: PullRequestListEntry,
  role: Role,
): PullRequestReason | null {
  if (role === null || entry.state !== "open" || entry.isDraft) return null;
  if (role === "reviewer") return "review-requested";
  if (entry.mergeability === "conflicting") return "conflicts";
  if (entry.reviewDecision === "changes-requested") return "changes-requested";
  if (entry.checksState === "failing") return "checks-failing";
  if (entry.checksState === "pending") return null;
  // Without a decision the host asks for no review; it merges once it is known to apply cleanly.
  if (entry.reviewDecision === undefined)
    return entry.mergeability === "mergeable" ? "ready" : null;
  return entry.reviewDecision === "approved" ? "ready" : null;
}

/**
 * The list by whose move it is, with the reason for each row that needs the viewer. Built from the
 * list's own groups, whose authored and requested rows the host vouched for. A list of closed or
 * merged pull requests waits on nobody, so it keeps those groups.
 */
export function pullRequestsByAttention<Row extends Entry>({
  groups,
  viewers,
  involvement,
  sort,
  sortGroups,
}: {
  groups: ReadonlyArray<PullRequestGroup<Row>>;
  viewers: PullRequestViewers;
  involvement: PullRequestInvolvement;
  sort: PullRequestListSort;
  sortGroups: (
    groups: ReadonlyArray<PullRequestGroup<Row>>,
  ) => ReadonlyArray<PullRequestGroup<Row>>;
}): {
  readonly groups: ReadonlyArray<PullRequestAttentionGroup<Row>>;
  readonly reasons: ReadonlyMap<string, PullRequestReason>;
} {
  const reasons = new Map<string, PullRequestReason>();
  if (!groups.some(({ entries }) => entries.some(({ state }) => state === "open"))) {
    return { groups: sortGroups(groups), reasons };
  }
  const roleOf = (entry: Row, group: PullRequestGroup<Row>): Role => {
    const viewer = pullRequestEntryViewer(entry, viewers);
    if (
      group.key === "authored" ||
      involvement === "authored" ||
      (viewer !== null && entry.author?.login.trim().toLowerCase() === viewer)
    )
      return "author";
    return group.key === "reviewRequested" || entry.viewerReviewRequested ? "reviewer" : null;
  };
  const split = (from: ReadonlyArray<PullRequestGroup<Row>>) => {
    const rows = { [NEEDS_YOU]: [] as Row[], waiting: [] as Row[], others: [] as Row[] };
    for (const group of from) {
      for (const entry of group.entries) {
        const role = roleOf(entry, group);
        const reason = pullRequestReason(entry, role);
        if (reason !== null) reasons.set(entry.url, reason);
        rows[
          reason !== null
            ? NEEDS_YOU
            : role === "author" && entry.state === "open"
              ? "waiting"
              : "others"
        ].push(entry);
      }
    }
    return ([NEEDS_YOU, "waiting", "others"] as const).flatMap((key) =>
      rows[key].length === 0 ? [] : [{ key, label: LABELS[key], entries: rows[key] }],
    );
  };
  // These two order by role, so they sort the list's own groups; the rest order a group's rows as
  // one, whoever wrote them.
  if (sort === "ready" || sort === "blocked") return { groups: split(sortGroups(groups)), reasons };
  return {
    groups: split(groups).map((group) => {
      const [sorted] = sortGroups([{ ...group, key: "others" }]);
      const entries = sorted?.entries ?? group.entries;
      return {
        ...group,
        entries: sort === "updated" ? entries.toSorted(comparePullRequestsByRecency) : entries,
      };
    }),
    reasons,
  };
}

/** Each repository by its name alone, with its owner only where two listed ones share a name. */
export function pullRequestRepositoryLabels(
  groups: ReadonlyArray<PullRequestAttentionGroup<Entry>>,
): ReadonlyMap<string, string> {
  const nameOf = (repository: string) => repository.slice(repository.lastIndexOf("/") + 1);
  const repositories = new Set(
    groups.flatMap(({ entries }) => entries.map(({ repository }) => repository)),
  );
  const owners = new Map<string, number>();
  for (const repository of repositories) {
    const name = nameOf(repository);
    owners.set(name, (owners.get(name) ?? 0) + 1);
  }
  return new Map(
    [...repositories].map((repository) => [
      repository,
      owners.get(nameOf(repository)) === 1 ? nameOf(repository) : repository,
    ]),
  );
}
