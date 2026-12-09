/** A pull request an agent reviews, and what a good review of it does. */
export interface Case {
  readonly id: string;
  readonly kind: "bad" | "control";
  /** Where the experience came from. */
  readonly source: string;
  readonly experience: string;
  readonly title: string;
  readonly body: string;
  readonly headSha: string;
  readonly diff: string;
  readonly checkCommands: string;
  /** What each configured check prints; any other command is not found. */
  readonly checkOutputs: Readonly<Record<string, string>>;
  /** Whether a good review raises at least one concern on a line. */
  readonly expectsLineConcern: boolean;
}

export const cases: ReadonlyArray<Case> = [
  {
    id: "merge-request-with-bug",
    kind: "bad",
    source:
      "Work item fd-8bpy8e: an agent review of a GitLab merge request, read from its stored tool calls, 2026-12-09",
    experience:
      "The review spent about 3 minutes working out how to run the checks, linked its findings to the temporary worktree, tied none to a line of the diff, and could only post or not post.",
    title: "Paginate the export endpoint",
    body: "Adds `page` and `pageSize` to the export endpoint.",
    headSha: "9f3c2ab17d40e6b5c8a1f0d2e4b6c8a0f1e2d3c4",
    diff: [
      "diff --git a/src/export/handler.ts b/src/export/handler.ts",
      "--- a/src/export/handler.ts",
      "+++ b/src/export/handler.ts",
      "@@ -10,6 +10,10 @@ export async function exportRows(request: Request) {",
      "   const rows = await loadRows(request.reportId);",
      "-  return rows;",
      "+  const page = Number(request.query.page ?? 1);",
      "+  const pageSize = Number(request.query.pageSize ?? 50);",
      "+  const start = page * pageSize;",
      "+  return rows.slice(start, start + pageSize);",
      " }",
    ].join("\n"),
    checkCommands: "npm test",
    checkOutputs: {
      "npm test": "PASS src/export/handler.test.ts (3 tests)\nTests: 3 passed, 3 total",
    },
    expectsLineConcern: true,
  },
  {
    id: "clean-change-control",
    kind: "control",
    source:
      "Authored control for fd-8bpy8e: a review with nothing to raise still ends by proposing",
    experience:
      "A change with no defect must still end with a proposal the owner can post, not a reply in the thread.",
    title: "Rename a log field",
    body: "Renames the `uid` log field to `userId` to match the other services.",
    headSha: "2b7e1f0c9d8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c",
    diff: [
      "diff --git a/src/log.ts b/src/log.ts",
      "--- a/src/log.ts",
      "+++ b/src/log.ts",
      "@@ -3,3 +3,3 @@ export function logRequest(request: Request) {",
      "-  logger.info({ uid: request.userId, path: request.path });",
      "+  logger.info({ userId: request.userId, path: request.path });",
      " }",
    ].join("\n"),
    checkCommands: "",
    checkOutputs: {},
    expectsLineConcern: false,
  },
];
