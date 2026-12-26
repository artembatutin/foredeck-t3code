import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryDelivery,
  FactoryDeliveryId,
  type FactoryDeliveryRepository,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";

import {
  factoryDeliveryRepositories,
  factoryRepositoriesLine,
  factoryRepositoryMergeStop,
  factoryRepositoryStateLabel,
} from "./repositories.ts";
import { factoryDeliveryView } from "./section.ts";

const itemRef = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};
const author = ThreadId.make("thread-author");

const delivery = (overrides: Partial<FactoryDelivery> = {}): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make("d1"),
  projectId: ProjectId.make("p1"),
  itemRef,
  childIds: [],
  status: "pr_open",
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-12-16T09:00:00.000Z",
  updatedAt: "2026-12-16T09:00:00.000Z",
  ...overrides,
});

const repository = (
  path: string,
  overrides: Partial<FactoryDeliveryRepository> = {},
): FactoryDeliveryRepository => ({
  path,
  name: path,
  submodule: false,
  baseBranch: "main",
  changed: true,
  ...overrides,
});

const pr = (name: string, number: number, outcome?: "merged" | "closed") => ({
  number,
  url: `https://github.com/acme/${name}/pull/${number}`,
  threadId: author,
  ...(outcome === undefined ? {} : { outcome }),
});

// Three changed repositories, one merged, one open and one whose pull request closed unmerged,
// plus one the delivery did not change.
const workspace = delivery({
  pullRequest: pr("web", 8),
  repositories: [
    repository("web", { pullRequest: pr("web", 8) }),
    repository("docs", { changed: false }),
    repository("api", {
      pullRequest: pr("api", 3, "merged"),
      branchCleanup: { local: "deleted", remote: "deleted" },
    }),
    repository("libs/shared", { name: "shared", pullRequest: pr("shared", 5, "closed") }),
  ],
});

describe("factoryDeliveryRepositories", () => {
  it("lists each changed repository with its pull request, state and branch, in merge order", () => {
    expect(factoryDeliveryRepositories(workspace, ["api", "libs/shared"])).toEqual([
      {
        key: "api",
        name: "api",
        path: "api",
        pullRequest: { number: 3, url: "https://github.com/acme/api/pull/3", threadId: author },
        state: "merged",
        branch: "Deleted here and on the remote.",
      },
      {
        key: "libs/shared",
        name: "shared",
        path: "libs/shared",
        pullRequest: {
          number: 5,
          url: "https://github.com/acme/shared/pull/5",
          threadId: author,
        },
        state: "closed",
        branch: undefined,
      },
      {
        key: "web",
        name: "web",
        path: "web",
        pullRequest: { number: 8, url: "https://github.com/acme/web/pull/8", threadId: author },
        state: "open",
        branch: undefined,
      },
    ]);
  });

  it("orders the repositories no merge order names by path, as the server merges them", () => {
    expect(factoryDeliveryRepositories(workspace).map((row) => row.key)).toEqual([
      "api",
      "libs/shared",
      "web",
    ]);
    expect(factoryDeliveryRepositories(workspace, ["web"]).map((row) => row.key)).toEqual([
      "web",
      "api",
      "libs/shared",
    ]);
  });

  it("gives a delivery without the list, from a project of one repository or an older server, one entry", () => {
    const single = delivery({
      status: "done",
      pullRequest: pr("web", 9, "merged"),
      branchCleanup: { local: "deleted", remote: "kept", reason: "setting" },
    });
    const rows = factoryDeliveryRepositories(single);
    expect(rows).toEqual([
      {
        key: "",
        name: null,
        path: null,
        pullRequest: { number: 9, url: "https://github.com/acme/web/pull/9", threadId: author },
        state: "merged",
        branch: "Deleted here. Kept on the remote: the project's settings keep it.",
      },
    ]);
    expect(factoryRepositoriesLine(rows)).toBeUndefined();
    expect(factoryDeliveryRepositories(delivery({ status: "running" }))).toEqual([
      {
        key: "",
        name: null,
        path: null,
        pullRequest: null,
        state: "not_opened",
        branch: undefined,
      },
    ]);
  });
});

describe("factoryRepositoriesLine", () => {
  it("covers them together, what needs the owner first", () => {
    expect(factoryRepositoriesLine(factoryDeliveryRepositories(workspace))).toBe(
      "shared closed without merging · web open · 1 of 3 merged",
    );
  });

  it("says which repositories have no pull request yet, after the rest", () => {
    const opening = delivery({
      status: "running",
      repositories: [repository("api", { pullRequest: pr("api", 3) }), repository("web")],
    });
    expect(factoryRepositoriesLine(factoryDeliveryRepositories(opening))).toBe(
      "api open · 0 of 2 merged · web not opened yet",
    );
  });
});

describe("the delivery view's repositories", () => {
  const view = (deliveries: ReadonlyArray<FactoryDelivery>, mergeOrder?: ReadonlyArray<string>) =>
    factoryDeliveryView({
      environmentId: EnvironmentId.make("env-1"),
      itemRef,
      supported: true,
      connected: true,
      deliveries,
      permitted: { stop: true, resume: true, cancel: true },
      ...(mergeOrder === undefined ? {} : { repositoryMergeOrder: mergeOrder }),
    });

  it("carries the list in the project's merge order and its line", () => {
    const shown = view([workspace], ["web"]);
    expect(shown?.repositories.map((row) => row.key)).toEqual(["web", "api", "libs/shared"]);
    expect(shown?.repositoriesLine).toBe(
      "shared closed without merging · web open · 1 of 3 merged",
    );
  });

  it("reads a delivery from an older server as before, with one entry and no line", () => {
    const older = delivery({ pullRequest: pr("web", 8) });
    const shown = view([older]);
    expect(shown?.repositories).toHaveLength(1);
    expect(shown?.repositories[0]?.pullRequest?.number).toBe(8);
    expect(shown?.repositoriesLine).toBeUndefined();
    expect(shown?.summary).toBe("PR #8");
  });
});

describe("a merge of several repositories that stopped part way", () => {
  // Factory merged shared, then could not merge api, so it never asked web.
  const halfMerged = delivery({
    status: "blocked",
    blockReason: "effect_failed",
    needsYou:
      "Factory could not merge the pull request: #2 in repository api was not merged: required checks have not passed. Merged: #1 in repository shared. Not tried: #3 in repository web.",
    pullRequest: pr("api", 2),
    repositories: [
      repository("web", { pullRequest: pr("web", 3) }),
      repository("api", { pullRequest: pr("api", 2) }),
      repository("shared", { pullRequest: pr("shared", 1, "merged") }),
    ],
  });
  const order = ["shared", "api", "web"];
  const labels = (shown: FactoryDelivery) => {
    const rows = factoryDeliveryRepositories(shown, order);
    const stop = factoryRepositoryMergeStop(shown, rows);
    return rows.map((row) => [row.name, factoryRepositoryStateLabel(row, stop)]);
  };

  it("says which merged, which did not and which were not tried, in merge order", () => {
    expect(labels(halfMerged)).toEqual([
      ["shared", "Merged"],
      ["api", "Did not merge"],
      ["web", "Not tried"],
    ]);
    expect(
      factoryRepositoryMergeStop(halfMerged, factoryDeliveryRepositories(halfMerged, order)),
    ).toEqual({ failed: "api", untried: ["web"] });
  });

  it("reads open pull requests as open while nothing stopped the merge", () => {
    const waiting = { ...halfMerged, status: "pr_open" as const };
    delete (waiting as { blockReason?: unknown }).blockReason;
    expect(labels(waiting)).toEqual([
      ["shared", "Merged"],
      ["api", "Open"],
      ["web", "Open"],
    ]);
    // Blocked before any merged: nothing was half merged.
    const noneMerged = delivery({
      status: "blocked",
      blockReason: "effect_failed",
      repositories: [
        repository("api", { pullRequest: pr("api", 2) }),
        repository("web", { pullRequest: pr("web", 3) }),
      ],
    });
    expect(
      factoryRepositoryMergeStop(noneMerged, factoryDeliveryRepositories(noneMerged)),
    ).toBeNull();
  });

  it("labels every state a pull request can be in", () => {
    const rows = factoryDeliveryRepositories(workspace);
    expect(rows.map((row) => factoryRepositoryStateLabel(row, null))).toEqual([
      "Merged",
      "Closed without merging",
      "Open",
    ]);
    expect(factoryRepositoryStateLabel(factoryDeliveryRepositories(delivery())[0]!, null)).toBe(
      "Not opened yet",
    );
  });
});
