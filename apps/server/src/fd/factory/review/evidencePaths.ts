import type { FactoryReview } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import { checkedInReview, validateReview } from "./validate.ts";
import type {
  FactoryReviewContext,
  FactoryReviewProblem,
  FactoryReviewValidation,
} from "./validate.ts";

/**
 * Resolving the worktree, or an evidence path for a reason other than its absence, failed. The
 * review cannot be judged, which is not the reviewer's to correct.
 */
export class FactoryEvidencePathError extends Schema.TaggedError<FactoryEvidencePathError>()(
  "FactoryEvidencePathError",
  {
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Factory could not resolve ${this.path}.`;
  }
}

/**
 * Missing, through a file used as a directory, a symlink loop, or a name longer than the file
 * system allows (Node reports that one as `Unknown`): nothing to read there.
 */
const isUnresolvable = ({ reason }: PlatformError.PlatformError) =>
  reason._tag === "NotFound" ||
  reason._tag === "BadResource" ||
  (reason._tag === "Unknown" &&
    typeof reason.cause === "object" &&
    reason.cause !== null &&
    "code" in reason.cause &&
    reason.cause.code === "ENAMETOOLONG");

/** A repository of a workspace: its name there, which starts its files' evidence paths, and its worktree. */
export interface FactoryEvidenceRepository {
  readonly name: string;
  readonly path: string;
}

/**
 * Problems with verified criteria's evidence paths: each must exist, its realpath inside its root.
 * In a workspace a path that starts with a repository's name resolves in that worktree, the
 * deepest match; others in the project folder. Failed or untested criteria's paths are not read.
 */
export const checkEvidencePaths = Effect.fn("checkEvidencePaths")(function* (
  worktreePath: string,
  review: FactoryReview,
  repositories: ReadonlyArray<FactoryEvidenceRepository> = [],
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const realRoot = (folder: string) =>
    fileSystem.realPath(folder).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.fail(new FactoryEvidencePathError({ path: folder, cause })),
      }),
    );
  const projectRoot = yield* realRoot(worktreePath);
  const byDepth = [...repositories].sort((left, right) => right.name.length - left.name.length);
  const locate = (evidencePath: string) => {
    const repository = byDepth.find(
      ({ name }) => name === "" || evidencePath.startsWith(`${name}/`),
    );
    return repository === undefined
      ? Effect.succeed({ root: projectRoot, relative: evidencePath })
      : realRoot(repository.path).pipe(
          Effect.map((root) => ({
            root,
            relative:
              repository.name === ""
                ? evidencePath
                : evidencePath.slice(repository.name.length + 1),
          })),
        );
  };
  const isInside = (root: string, resolved: string) => {
    const relative = path.relative(root, resolved);
    return !(
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    );
  };
  const problemsOf = (
    evidencePath: string,
    root: string,
    relative: string,
  ): Effect.Effect<ReadonlyArray<FactoryReviewProblem>, FactoryEvidencePathError> => {
    const target = path.join(root, relative);
    const quoted = JSON.stringify(evidencePath);
    return fileSystem.realPath(target).pipe(
      Effect.map((resolved): ReadonlyArray<FactoryReviewProblem> =>
        isInside(root, resolved)
          ? []
          : [
              {
                rule: "evidence_path_outside_worktree",
                description: `Evidence path ${quoted} resolves outside the worktree.`,
              },
            ],
      ),
      Effect.catchTags({
        PlatformError: (cause) =>
          isUnresolvable(cause)
            ? Effect.succeed([
                {
                  rule: "evidence_path_missing",
                  description: `Evidence path ${quoted} does not exist in the worktree.`,
                } as const,
              ])
            : Effect.fail(new FactoryEvidencePathError({ path: target, cause })),
      }),
    );
  };
  const paths = new Set(
    review.acceptance
      .filter((check) => check.status === "verified")
      .flatMap((check) => check.paths),
  );
  const problems = yield* Effect.forEach(
    paths,
    (evidencePath) =>
      locate(evidencePath).pipe(
        Effect.flatMap(({ root, relative }) => problemsOf(evidencePath, root, relative)),
      ),
    { concurrency: 8 },
  );
  return problems.flat();
});

/**
 * Problems with verified criteria none of whose paths is itself a file the branch changed:
 * evidence the branch left untouched, or a directory merely holding a change, shows no work.
 */
export const checkChangedEvidence = (
  review: FactoryReview,
  changedPaths: ReadonlyArray<string>,
): ReadonlyArray<FactoryReviewProblem> => {
  // Review paths decode normalized, as git names files: no `.` segment or trailing slash.
  const changed = new Set(changedPaths);
  return review.acceptance
    .filter(
      (check) =>
        check.status === "verified" &&
        checkedInReview(check) &&
        !check.paths.some((p) => changed.has(p)),
    )
    .map((check) => ({
      rule: "evidence_not_changed",
      description: `Criterion ${check.criterion} is verified, but none of its paths is a file this branch changed; cite a changed file that proves it, such as its test, or mark it untested.`,
    }));
};

/**
 * `validateReview` plus the evidence path checks, `changedPaths` being the files the branch
 * changed, or null for a branch that reports its item already done, whose evidence is on the base.
 * Path problems make the review invalid, reported together with its structural problems.
 */
export const validateReviewInWorktree = Effect.fn("validateReviewInWorktree")(function* (
  worktreePath: string,
  review: FactoryReview,
  context: FactoryReviewContext,
  changedPaths: ReadonlyArray<string> | null,
  repositories?: ReadonlyArray<FactoryEvidenceRepository>,
) {
  const pathProblems = [
    ...(yield* checkEvidencePaths(worktreePath, review, repositories)),
    ...(changedPaths === null ? [] : checkChangedEvidence(review, changedPaths)),
  ];
  const validation = validateReview(review, context);
  if (pathProblems.length === 0) return validation;
  const problems = validation.status === "invalid" ? validation.problems : [];
  const invalid: FactoryReviewValidation = {
    status: "invalid",
    problems: [...problems, ...pathProblems],
  };
  return invalid;
});
