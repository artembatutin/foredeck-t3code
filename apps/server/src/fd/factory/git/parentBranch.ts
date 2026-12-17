/** The branch a base ref names, without its remote: `refs/remotes/origin/release/a` is `release/a`. */
export const branchOfRef = (ref: string) => ref.replace(/^refs\/(?:remotes\/[^/]+|heads)\//, "");

/**
 * The parent item's own branch a delivery started from, or undefined when it started from a
 * branch Factory did not make, as the default one: only a name the project's parent branch pattern
 * makes is taken as a parent's.
 */
export const parentBranchOf = (baseRef: string, parentBranchPattern: string) => {
  const branch = branchOfRef(baseRef);
  const pattern = parentBranchPattern
    .split(/(\{key\}|\{slug\})/)
    .map((part) =>
      part === "{key}"
        ? ".+"
        : part === "{slug}"
          ? ".*"
          : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("");
  return new RegExp(`^${pattern}$`).test(branch) ? branch : undefined;
};
