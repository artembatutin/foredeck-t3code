import type { BranchKeepReason } from "@t3tools/contracts/fd/branch-hygiene";
import { CONFIRMABLE_BRANCH_KEEP_REASONS } from "@t3tools/contracts/fd/branch-hygiene";

export interface RefRow {
  /** The full ref, as `refs/heads/feature/a`. */
  readonly ref: string;
  readonly sha: string;
  readonly ahead: number | null;
  readonly behind: number | null;
  readonly merged: boolean;
  /** Unix seconds; null when the tip is not a commit. */
  readonly committedAt: number | null;
  readonly subject: string;
}

const FIELDS = ["%(refname)", "%(objectname)", "%(committerdate:unix)", "%(symref)", "%(subject)"];

/** Fields end in NUL, which no ref or commit subject holds; with a base, one walk adds divergence. */
export const refFormat = (baseSha: string | null) =>
  [...FIELDS, ...(baseSha === null ? [] : [`%(ahead-behind:${baseSha})`])]
    .map((field) => `${field}%00`)
    .join("");

/** Rows of `refFormat`; symbolic refs such as `origin/HEAD` are left out. */
export const parseRefRows = (stdout: string, withDivergence: boolean): ReadonlyArray<RefRow> => {
  const width = FIELDS.length + (withDivergence ? 1 : 0);
  const fields = stdout.split("\0");
  const rows: RefRow[] = [];
  for (let at = 0; at + width <= fields.length; at += width) {
    const [ref = "", sha = "", date = "", symref = "", subject = "", divergence = ""] =
      fields.slice(at, at + width);
    if (symref !== "") continue;
    const [ahead, behind] = divergence.split(" ").map(Number);
    rows.push({
      ref: ref.trimStart(),
      sha,
      ahead: withDivergence ? (ahead ?? null) : null,
      behind: withDivergence ? (behind ?? null) : null,
      merged: withDivergence && ahead === 0,
      committedAt: /^\d+$/.test(date) ? Number(date) : null,
      subject,
    });
  }
  return rows;
};

export interface WorktreeRow {
  readonly path: string;
  readonly sha: string | null;
  readonly branch: string | null;
  readonly bare: boolean;
  readonly locked: boolean;
  readonly prunable: boolean;
}

/** `git worktree list --porcelain -z`: attributes end in NUL, and each worktree in one more. */
export const parseWorktreeRows = (stdout: string): ReadonlyArray<WorktreeRow> =>
  stdout
    .split("\0\0")
    .map((block) => block.split("\0").filter((line) => line.length > 0))
    .flatMap((lines) => {
      const valueOf = (name: string) =>
        lines.find((line) => line === name || line.startsWith(`${name} `))?.slice(name.length + 1);
      const path = valueOf("worktree");
      if (path === undefined) return [];
      return [
        {
          path,
          sha: valueOf("HEAD") ?? null,
          branch: valueOf("branch")?.replace(/^refs\/heads\//, "") ?? null,
          bare: valueOf("bare") !== undefined,
          locked: valueOf("locked") !== undefined,
          prunable: valueOf("prunable") !== undefined,
        },
      ];
    });

/** Whether a protected pattern names the branch: `*` within a path segment, `**` across them. */
export const matchesBranchPattern = (pattern: string, name: string) =>
  new RegExp(
    `^${pattern
      .split(/(\*+)/)
      .map((part) =>
        part === "*"
          ? "[^/]*"
          : part.startsWith("*")
            ? ".*"
            : part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join("")}$`,
  ).test(name);

/** The reasons that still hold it once the confirmed ones are lifted, refusals first. */
export const holding = (
  keep: ReadonlyArray<BranchKeepReason>,
  confirmed: ReadonlySet<BranchKeepReason>,
) =>
  keep.filter((reason) => !(CONFIRMABLE_BRANCH_KEEP_REASONS.has(reason) && confirmed.has(reason)));
