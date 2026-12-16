import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";

/** The path with its links resolved; as given when it cannot be resolved. */
export const resolvedPath = Effect.fnUntraced(function* (target: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => path.resolve(target)));
});

export interface CheckoutThread {
  readonly threadId: string;
  readonly title: string;
  readonly projectId: string;
  readonly branch: string | null;
  /** The checkouts it runs in, links resolved. */
  readonly roots: ReadonlyArray<string>;
  /** A run, run activity or background task is going on. */
  readonly working: boolean;
  /** Neither settled nor archived. */
  readonly open: boolean;
}

/**
 * Every thread with the checkouts it runs in, settled and archived ones included: a background
 * command can outlive the settle. Core checks this only for shared checkouts.
 */
export const readCheckoutThreads = Effect.fn("BranchHygiene.readCheckoutThreads")(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const snapshot = yield* projections.getShellSnapshot();
  const projectRoots = new Map(
    (yield* projects.list({ includeDeleted: true })).map(
      (project) => [project.projectId, project.workspaceRoot] as const,
    ),
  );
  // Threads share few checkouts, so each is resolved once.
  const known = new Map<string, string>();
  const resolve = Effect.fnUntraced(function* (root: string) {
    const found = known.get(root) ?? (yield* resolvedPath(root));
    known.set(root, found);
    return found;
  });
  const archived = new Set(snapshot.archivedThreads.map(({ id }) => id));
  return yield* Effect.forEach([...snapshot.threads, ...snapshot.archivedThreads], (thread) => {
    const projectRoot = projectRoots.get(thread.projectId);
    const checkouts =
      thread.worktreePath !== null
        ? [thread.worktreePath]
        : thread.workspaceBinding !== undefined
          ? thread.workspaceBinding.repositories.map(({ rootPath }) => rootPath)
          : projectRoot === undefined
            ? []
            : [projectRoot];
    return Effect.map(Effect.forEach(checkouts, resolve), (roots): CheckoutThread => ({
      threadId: thread.id,
      title: thread.title,
      projectId: thread.projectId,
      branch: thread.branch,
      roots,
      working:
        thread.activeRunId !== null ||
        thread.activityRunStatus != null ||
        (thread.pendingBackgroundTasks?.length ?? 0) > 0,
      open:
        !archived.has(thread.id) &&
        thread.settledOverride !== "settled" &&
        thread.settledAt === null,
    }));
  });
});

/** Whether the thread runs in the checkout at `root` (resolved) or in a folder inside it. */
export const runsIn = (path: Path.Path, thread: CheckoutThread, root: string) =>
  thread.roots.some((checkout) => {
    const relative = path.relative(root, checkout);
    return (
      relative === "" ||
      (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
    );
  });
