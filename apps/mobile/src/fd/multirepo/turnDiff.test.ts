import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import type { RepositoryProject, RepositoryThread } from "@t3tools/client-runtime/fd/multirepo";
import { describe, expect, it } from "vite-plus/test";

import { findTurnChangingLinkedFile } from "./turnDiff";

const repositories = [
  { id: "web", name: "web", rootPath: "/work/web" },
  { id: "api", name: "api", rootPath: "/work/api" },
];
const project = {
  id: "project",
  environmentId: "environment",
  workspaceRoot: "/work/web",
  repositories,
} as unknown as RepositoryProject;
const multiThread = {
  id: "thread",
  worktreePath: null,
  workspaceBinding: { defaultCwd: "/work/web", repositories },
} as unknown as RepositoryThread;
const file = (path: string) => ({ path, kind: "modified", additions: 1, deletions: 0 });
const turn = (
  checkpointTurnCount: number,
  files: ReadonlyArray<string>,
  groups?: Record<string, ReadonlyArray<string>>,
) =>
  ({
    checkpointTurnCount,
    files: files.map(file),
    ...(groups
      ? {
          repositoryGroups: repositories.map((repository) => ({
            repository,
            available: groups[repository.id] !== undefined,
            message: "",
            files: (groups[repository.id] ?? []).map(file),
          })),
        }
      : {}),
  }) as unknown as ThreadCheckpointSummary;

describe("findTurnChangingLinkedFile", () => {
  it("finds a file of another repository in that repository's own turn diff", () => {
    const summaries = [
      turn(1, ["src/index.ts"], { web: ["src/index.ts"], api: ["src/index.ts"] }),
      turn(2, ["src/index.ts"], { web: ["src/index.ts"] }),
    ];
    const find = (fullPath: string) =>
      findTurnChangingLinkedFile({
        project,
        thread: multiThread,
        summaries,
        fullPath,
        relativePath: undefined,
      });
    expect(find("/work/api/src/index.ts")).toEqual({
      summary: summaries[0],
      path: "src/index.ts",
      repositoryId: "api",
    });
    expect(find("/work/web/src/index.ts")?.repositoryId).toBe("web");
    expect(find("/work/web/src/index.ts")?.summary).toBe(summaries[1]);
    expect(find("/elsewhere/src/index.ts")).toBeNull();
  });

  it("reads a single-repository thread's own turns", () => {
    const summaries = [turn(1, ["src/index.ts"])];
    expect(
      findTurnChangingLinkedFile({
        project: { ...project, repositories: undefined },
        thread: { ...multiThread, workspaceBinding: undefined },
        summaries,
        fullPath: "/work/web/src/index.ts",
        relativePath: "src/index.ts",
      }),
    ).toEqual({ summary: summaries[0], path: "src/index.ts" });
  });
});
