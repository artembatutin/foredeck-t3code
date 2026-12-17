import type { FactoryDelivery } from "@t3tools/contracts/fd/factory";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { factoryBranchCleanupLine } from "./branchCleanup.ts";
import { factoryLinkableUrl } from "./model.ts";

/**
 * Where a repository's pull request stands: `not_opened` before the delivery opens one in it,
 * `closed` once it closed without merging, `unknown` for an outcome this build cannot read.
 */
export type FactoryRepositoryState = "not_opened" | "open" | "merged" | "closed" | "unknown";

/** One repository a delivery changed, as every client lists it. */
export interface FactoryRepositoryRow {
  readonly key: string;
  /** Its name; null for a project of one repository, which needs none. */
  readonly name: string | null;
  /** Its path in the project's workspace; null for a project of one repository. */
  readonly path: string | null;
  readonly pullRequest: {
    readonly number: number;
    /** Null when it should not be linked; see `factoryLinkableUrl`. */
    readonly url: string | null;
    readonly threadId: NonNullable<FactoryDelivery["pullRequest"]>["threadId"];
  } | null;
  readonly state: FactoryRepositoryState;
  /** What became of its branch once the delivery ended; undefined until then. */
  readonly branch: string | undefined;
}

const stateOf = (pullRequest: FactoryDelivery["pullRequest"]): FactoryRepositoryState =>
  pullRequest === undefined
    ? "not_opened"
    : pullRequest.outcome === undefined
      ? "open"
      : pullRequest.outcome;

const pullRequestOf = (pullRequest: FactoryDelivery["pullRequest"]) =>
  pullRequest === undefined
    ? null
    : {
        number: pullRequest.number,
        url: factoryLinkableUrl(pullRequest.url),
        threadId: pullRequest.threadId,
      };

/**
 * Each repository a delivery changed, with its pull request, where that stands and what became of
 * its branch, in the order they merge: those `mergeOrder` names, in that order, then the rest by
 * path, as the server merges them. A project of one repository, and a delivery from a server that
 * sends no list, has one entry from the delivery's own pull request and branch.
 */
export const factoryDeliveryRepositories = (
  delivery: Pick<FactoryDelivery, "repositories" | "pullRequest" | "branchCleanup">,
  mergeOrder: ReadonlyArray<string> = [],
  resolve: M = mFallback,
): ReadonlyArray<FactoryRepositoryRow> => {
  if (delivery.repositories === undefined) {
    return [
      {
        key: "",
        name: null,
        path: null,
        pullRequest: pullRequestOf(delivery.pullRequest),
        state: stateOf(delivery.pullRequest),
        branch: factoryBranchCleanupLine(delivery.branchCleanup, resolve),
      },
    ];
  }
  return factoryRepositoriesInMergeOrder(
    delivery.repositories
      .filter((repository) => repository.changed || repository.pullRequest !== undefined)
      .map((repository) => ({
        key: repository.path,
        name: repository.name,
        path: repository.path,
        pullRequest: pullRequestOf(repository.pullRequest),
        state: stateOf(repository.pullRequest),
        branch: factoryBranchCleanupLine(repository.branchCleanup, resolve),
      })),
    mergeOrder,
  );
};

/**
 * Rows in the order they merge: those `mergeOrder` names, in that order, then the rest by path.
 * A surface that lists rows before the project's settings load sorts them again once they do.
 */
export const factoryRepositoriesInMergeOrder = (
  rows: ReadonlyArray<FactoryRepositoryRow>,
  mergeOrder: ReadonlyArray<string>,
): ReadonlyArray<FactoryRepositoryRow> => {
  const rank = (path: string) => {
    const at = mergeOrder.indexOf(path);
    return at === -1 ? mergeOrder.length : at;
  };
  return [...rows].sort(
    (a, b) => rank(a.key) - rank(b.key) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
};

/**
 * The repositories of a delivery across several in one line, what needs the owner first:
 * `web closed without merging · api open · 1 of 3 merged`. Undefined for one repository, whose
 * pull request the delivery's own line already covers.
 */
export const factoryRepositoriesLine = (
  rows: ReadonlyArray<FactoryRepositoryRow>,
  resolve: M = mFallback,
): string | undefined => {
  if (rows.length < 2) return undefined;
  const names = (state: FactoryRepositoryState) =>
    rows
      .filter((row) => row.state === state)
      .map((row) => row.name ?? row.key)
      .join(", ");
  const closed = names("closed");
  const open = names("open");
  const notOpened = names("not_opened");
  const merged = rows.filter((row) => row.state === "merged").length;
  return [
    closed === "" ? undefined : resolve(msg`${{ repositories: closed }} closed without merging`),
    open === "" ? undefined : resolve(msg`${{ repositories: open }} open`),
    resolve(msg`${{ merged }} of ${{ total: rows.length }} merged`),
    notOpened === "" ? undefined : resolve(msg`${{ repositories: notOpened }} not opened yet`),
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
};

/**
 * A merge of several repositories that stopped part way: some merged and the delivery blocked on
 * the merge with the rest open. Factory merges in order and stops at the first it cannot, so the
 * first open one is the one that failed, the delivery's `needsYou` says why, and those after it
 * were not tried. Null for any other delivery.
 */
export const factoryRepositoryMergeStop = (
  delivery: Pick<FactoryDelivery, "status" | "blockReason">,
  rows: ReadonlyArray<FactoryRepositoryRow>,
): { readonly failed: string; readonly untried: ReadonlyArray<string> } | null => {
  if (delivery.status !== "blocked" || delivery.blockReason !== "effect_failed") return null;
  const open = rows.filter((row) => row.state === "open");
  const [failed, ...untried] = open;
  if (failed === undefined || !rows.some((row) => row.state === "merged")) return null;
  return { failed: failed.key, untried: untried.map((row) => row.key) };
};

/** Where one repository's pull request stands, in a word or two; see `factoryRepositoryMergeStop`. */
export const factoryRepositoryStateLabel = (
  row: FactoryRepositoryRow,
  stop: ReturnType<typeof factoryRepositoryMergeStop>,
  resolve: M = mFallback,
): string => {
  if (stop?.failed === row.key) {
    return resolve(msg({ context: "a pull request Factory tried to merge" })`Did not merge`);
  }
  if (stop?.untried.includes(row.key) === true) {
    return resolve(msg({ context: "a pull request Factory did not try to merge" })`Not tried`);
  }
  switch (row.state) {
    case "not_opened":
      return resolve(msg({ context: "a repository's pull request" })`Not opened yet`);
    case "open":
      return resolve(msg({ context: "a pull request" })`Open`);
    case "merged":
      return resolve(msg({ context: "a pull request" })`Merged`);
    case "closed":
      return resolve(msg({ context: "a pull request" })`Closed without merging`);
    case "unknown":
      return resolve(msg({ context: "a pull request whose state this app cannot read" })`Unknown`);
  }
};
