import type { WorkVersion } from "@t3tools/contracts/fd/work-management";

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

/**
 * The versions the Filter menu offers: unreleased ones first, then released and archived ones for
 * a fold, each in the project's own order.
 */
export const workVersionFilterChoices = (
  versions: ReadonlyArray<WorkVersion>,
): {
  readonly unreleased: ReadonlyArray<WorkVersion>;
  readonly released: ReadonlyArray<WorkVersion>;
} => ({
  unreleased: versions.filter((version) => !version.released && !version.archived),
  released: versions.filter((version) => version.released || version.archived),
});

/** The versions a release can move its open items to: the other unreleased ones. */
export const workReleaseTargets = (
  versions: ReadonlyArray<WorkVersion>,
  releasing: Pick<WorkVersion, "id">,
): ReadonlyArray<WorkVersion> =>
  versions.filter(
    (version) => version.id !== releasing.id && !version.released && !version.archived,
  );

/**
 * What releasing `version` sends: released, dated `today` unless it already has a date, its open
 * items moved to `moveOpenTo` or left where they are when that is null.
 */
export const workReleaseInput = <SourceId extends string>(input: {
  readonly sourceId: SourceId;
  readonly version: Pick<WorkVersion, "id" | "releaseDate">;
  readonly today: string;
  readonly moveOpenTo: string | null;
}) => ({
  sourceId: input.sourceId,
  versionId: input.version.id,
  released: true,
  ...(input.version.releaseDate === null ? { releaseDate: input.today } : {}),
  ...(input.moveOpenTo === null ? {} : { moveOpenTo: input.moveOpenTo }),
});
