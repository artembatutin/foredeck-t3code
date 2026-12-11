import type { WorkVersion } from "@t3tools/contracts/fd/work-management";

/**
 * What the fix versions picker offers for `typed`: the project's unreleased versions the item
 * does not have, whose names contain it, and the name to create when no version has it.
 */
export const workVersionChoices = (
  versions: ReadonlyArray<WorkVersion>,
  onItem: ReadonlyArray<string>,
  typed: string,
): { readonly choices: ReadonlyArray<WorkVersion>; readonly create: string | null } => {
  const name = typed.trim();
  const needle = name.toLowerCase();
  const had = new Set(onItem.map((entry) => entry.toLowerCase()));
  const choices = versions.filter(
    (version) =>
      !version.released &&
      !version.archived &&
      !had.has(version.name.toLowerCase()) &&
      version.name.toLowerCase().includes(needle),
  );
  const exists = versions.some((version) => version.name.toLowerCase() === needle);
  return { choices, create: name.length === 0 || exists ? null : name };
};
