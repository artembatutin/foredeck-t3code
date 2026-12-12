import type { WorkStatus, WorkVersion } from "@t3tools/contracts/fd/work-management";

/**
 * What the fix versions picker offers for `typed`: the project's unreleased versions the item
 * does not have, whose names contain it, and the name to create when no version has it. Dated
 * versions come first, nearest date first, then undated ones in the project's order.
 */
export const workVersionChoices = (
  versions: ReadonlyArray<WorkVersion>,
  onItem: ReadonlyArray<string>,
  typed: string,
): { readonly choices: ReadonlyArray<WorkVersion>; readonly create: string | null } => {
  const name = typed.trim();
  const needle = name.toLowerCase();
  const had = new Set(onItem.map((entry) => entry.toLowerCase()));
  const choices = versions
    .filter(
      (version) =>
        !version.released &&
        !version.archived &&
        !had.has(version.name.toLowerCase()) &&
        version.name.toLowerCase().includes(needle),
    )
    .sort(byReleaseDate);
  const exists = versions.some((version) => version.name.toLowerCase() === needle);
  return { choices, create: name.length === 0 || exists ? null : name };
};

const byReleaseDate = (a: WorkVersion, b: WorkVersion) =>
  a.releaseDate === b.releaseDate
    ? 0
    : a.releaseDate === null
      ? 1
      : b.releaseDate === null
        ? -1
        : a.releaseDate.localeCompare(b.releaseDate);

const byName = (a: WorkVersion, b: WorkVersion) =>
  a.name.localeCompare(b.name, undefined, { numeric: true });

/**
 * The versions the Filter menu offers: the selected ones first, then unreleased ones by release
 * date, nearest first, then undated ones by name, and released or archived ones for a fold, each
 * group without the selected ones.
 */
export const workVersionFilterChoices = (
  versions: ReadonlyArray<WorkVersion>,
  selected: ReadonlyArray<string>,
): {
  readonly selected: ReadonlyArray<WorkVersion>;
  readonly unreleased: ReadonlyArray<WorkVersion>;
  readonly released: ReadonlyArray<WorkVersion>;
} => {
  const isReleased = (version: WorkVersion) => version.released || version.archived;
  const ordered = [
    ...versions
      .filter((version) => !isReleased(version))
      .sort((a, b) => byReleaseDate(a, b) || byName(a, b)),
    ...versions.filter(isReleased),
  ];
  const chosen = (version: WorkVersion) => selected.includes(version.name);
  const rest = ordered.filter((version) => !chosen(version));
  return {
    selected: ordered.filter(chosen),
    unreleased: rest.filter((version) => !isReleased(version)),
    released: rest.filter(isReleased),
  };
};

/** The versions a release can move its open items to: the other unreleased ones. */
export const workReleaseTargets = (
  versions: ReadonlyArray<WorkVersion>,
  releasing: Pick<WorkVersion, "id">,
): ReadonlyArray<WorkVersion> =>
  versions.filter(
    (version) => version.id !== releasing.id && !version.released && !version.archived,
  );

/**
 * What releasing `version` sends: released on `releaseDate`, its open items moved to `moveOpenTo`
 * or left where they are when that is null.
 */
export const workReleaseInput = <SourceId extends string>(input: {
  readonly sourceId: SourceId;
  readonly version: Pick<WorkVersion, "id">;
  readonly releaseDate: string;
  readonly moveOpenTo: string | null;
}) => ({
  sourceId: input.sourceId,
  versionId: input.version.id,
  released: true,
  releaseDate: input.releaseDate,
  ...(input.moveOpenTo === null ? {} : { moveOpenTo: input.moveOpenTo }),
});

/** How a write moves one fix version's counts: its items and its open ones. */
export interface WorkVersionCountChange {
  readonly version: string;
  readonly total: number;
  readonly open: number;
}

const closed = (status: WorkStatus) => status === "done" || status === "cancelled";

/**
 * How writing `change` to `item` moves its fix versions' counts: a version added or removed counts
 * the item in or out, and a status into or out of done moves it between open and done. A status
 * that cannot be told before the write (null or unknown) moves nothing; the re-read settles it.
 */
export const workVersionCountChanges = (
  item: { readonly fixVersions?: ReadonlyArray<string> | undefined; readonly status: WorkStatus },
  change: {
    readonly fixVersions?: {
      readonly add: ReadonlyArray<string>;
      readonly remove: ReadonlyArray<string>;
    };
    readonly status?: WorkStatus | null;
  },
): ReadonlyArray<WorkVersionCountChange> => {
  const before = item.fixVersions ?? [];
  const has = (names: ReadonlyArray<string>, name: string) =>
    names.some((other) => other.toLowerCase() === name.toLowerCase());
  const removed = before.filter((name) => has(change.fixVersions?.remove ?? [], name));
  const kept = before.filter((name) => !has(removed, name));
  const added = [...new Set(change.fixVersions?.add ?? [])].filter(
    (name) => !has(kept, name) && !has(change.fixVersions?.remove ?? [], name),
  );
  const to = change.status ?? item.status;
  const known = item.status !== "unknown" && to !== "unknown";
  const wasOpen = !closed(item.status);
  const isOpen = !closed(to);
  return [
    ...removed.map((version) => ({ version, total: -1, open: wasOpen ? -1 : 0 })),
    ...added.map((version) => ({ version, total: 1, open: isOpen ? 1 : 0 })),
    ...(known && wasOpen !== isOpen
      ? kept.map((version) => ({ version, total: 0, open: isOpen ? 1 : -1 }))
      : []),
  ];
};
