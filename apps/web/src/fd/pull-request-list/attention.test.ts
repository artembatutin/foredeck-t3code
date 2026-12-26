import type { PullRequestListEntry } from "@t3tools/contracts/pullRequest";
import { describe, expect, it } from "vite-plus/test";

import { groupPullRequestsByInvolvement } from "../../components/pullRequest/pullRequestList.logic";
import {
  pullRequestReason,
  pullRequestRepositoryLabels,
  pullRequestsByAttention,
} from "./attention";

const entry = (number: number, overrides: Partial<PullRequestListEntry> = {}) =>
  ({
    number,
    url: `https://git.example.test/acme/web/pull/${number}`,
    host: "git.example.test",
    repository: "acme/web",
    author: { login: "riley" },
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    viewerReviewRequested: false,
    labels: [],
    additions: 1,
    deletions: 1,
    createdAt: "2026-07-01T10:00:00.000Z",
    updatedAt: `2026-07-${String(number).padStart(2, "0")}T10:00:00.000Z`,
    ...overrides,
  }) as PullRequestListEntry;
const other = { author: { login: "nadia" } } as Partial<PullRequestListEntry>;
const viewers = { "git.example.test": "Riley" };
const byAttention = (
  entries: ReadonlyArray<PullRequestListEntry>,
  sort: "ready" | "updated" = "updated",
) =>
  pullRequestsByAttention({
    groups: groupPullRequestsByInvolvement(entries, viewers),
    viewers,
    involvement: "all",
    sort,
    sortGroups: (groups) => groups,
  });

describe("pullRequestReason", () => {
  it("names what blocks your own pull request first", () => {
    const reason = (overrides: Partial<PullRequestListEntry>) =>
      pullRequestReason(entry(1, overrides), "author");
    const blocked = { reviewDecision: "changes-requested", checksState: "failing" } as const;
    expect(reason({ ...blocked, mergeability: "conflicting" })).toBe("conflicts");
    expect(reason(blocked)).toBe("changes-requested");
    expect(reason({ checksState: "failing" })).toBe("checks-failing");
    expect(reason({ checksState: "passing", reviewDecision: "approved" })).toBe("ready");
  });

  it("waits on others for a review, running checks, a draft and an unknown merge state", () => {
    const reason = (overrides: Partial<PullRequestListEntry>) =>
      pullRequestReason(entry(1, overrides), "author");
    expect(reason({ reviewDecision: "review-required", checksState: "passing" })).toBeNull();
    expect(reason({ reviewDecision: "approved", checksState: "pending" })).toBeNull();
    expect(reason({ isDraft: true, checksState: "failing" })).toBeNull();
    expect(reason({ mergeability: "unknown" })).toBeNull();
  });

  it("is ready without a review where the host asks for none", () => {
    expect(pullRequestReason(entry(1, { checksState: "passing" }), "author")).toBe("ready");
    expect(pullRequestReason(entry(1), "author")).toBe("ready");
  });
});

describe("pullRequestsByAttention", () => {
  it("groups by whose move it is and says why", () => {
    const { groups, reasons } = byAttention([
      entry(1, { checksState: "failing" }),
      entry(2, { reviewDecision: "review-required" }),
      entry(3, { ...other, viewerReviewRequested: true }),
      entry(4, other),
      entry(5, { ...other, viewerReviewRequested: true, isDraft: true }),
    ]);
    expect(groups.map(({ key, entries }) => [key, entries.map(({ number }) => number)])).toEqual([
      ["needsYou", [3, 1]],
      ["waiting", [2]],
      ["others", [5, 4]],
    ]);
    expect([...reasons.values()].toSorted()).toEqual(["checks-failing", "review-requested"]);
  });

  it("keeps a role's order for the sorts that rank by role", () => {
    const { groups } = byAttention(
      [entry(9, { ...other, viewerReviewRequested: true }), entry(1)],
      "ready",
    );
    expect(groups[0]!.entries.map(({ number }) => number)).toEqual([1, 9]);
  });

  it("leaves a list of merged pull requests in its own groups", () => {
    const { groups, reasons } = byAttention([entry(1, { state: "merged" })]);
    expect(groups.map(({ key }) => key)).toEqual(["authored"]);
    expect(reasons.size).toBe(0);
  });
});

describe("pullRequestRepositoryLabels", () => {
  it("names the owner only where two repositories share a name", () => {
    const entries = ["acme/web", "nadia/web", "acme/api"].map((repository, index) =>
      entry(index + 1, { repository }),
    );
    expect([...pullRequestRepositoryLabels([{ key: "others", label: "", entries }])]).toEqual([
      ["acme/web", "acme/web"],
      ["nadia/web", "nadia/web"],
      ["acme/api", "api"],
    ]);
  });
});
